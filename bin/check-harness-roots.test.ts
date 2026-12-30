import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  checkBunfig,
  checkHarnessRoots,
  checkManifest,
  harnessCandidatesFromPaths,
  MIN_RELEASE_AGE_SECONDS,
} from './check-harness-roots'

const VALID_BUNFIG = `[install]\nlinker = "isolated"\nminimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}\n`
const VALID_MANIFEST = '{\n  "name": "fixture",\n  "trustedDependencies": ["workerd"]\n}\n'

interface WriteHarnessParams {
  harnessesDir: string
  name: string
  bunfig?: string
  manifest?: string
  lockfile?: string
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'check-harness-roots-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

function writeHarness(params: WriteHarnessParams): string {
  const root = join(params.harnessesDir, params.name)
  mkdirSync(root, {recursive: true})
  if (params.bunfig !== undefined) {
    writeFileSync(join(root, 'bunfig.toml'), params.bunfig)
  }
  if (params.manifest !== undefined) {
    writeFileSync(join(root, 'package.json'), params.manifest)
  }
  if (params.lockfile !== undefined) {
    writeFileSync(join(root, 'bun.lock'), params.lockfile)
  }
  return root
}

function writeValidHarness(harnessesDir: string, name: string): string {
  return writeHarness({
    harnessesDir,
    name,
    bunfig: VALID_BUNFIG,
    manifest: VALID_MANIFEST,
    lockfile: '{}\n',
  })
}

test('harnessCandidatesFromPaths normalizes, deduplicates, sorts, and keeps single segments', () => {
  const candidates = harnessCandidatesFromPaths([
    '  workspaces/harnesses/zebra/src/index.ts  ',
    '',
    '   ',
    'workspaces/harnesses/opencode/bunfig.toml',
    'workspaces/harnesses/opencode/package.json',
    'workspaces/harnesses/alpha/bun.lock',
    'workspaces/harnesses/',
    'README.md',
    'evil',
    'alpha/nested.txt',
  ])
  expect(candidates).toEqual(['README.md', 'alpha', 'evil', 'opencode', 'zebra'])
})

test('checkBunfig accepts isolated linker with minimumReleaseAge at or above minimum', () => {
  const file = 'workspaces/harnesses/opencode/bunfig.toml'
  expect(checkBunfig({file, text: VALID_BUNFIG})).toEqual([])
  const higherWithDate = [
    '[meta]',
    'created = 2026-12-29',
    '',
    '[install]',
    'linker = "isolated"',
    'minimumReleaseAge = 172800',
    '',
  ].join('\n')
  expect(checkBunfig({file, text: higherWithDate})).toEqual([])
})

test('checkBunfig flags invalid TOML without throwing', () => {
  const findings = checkBunfig({
    file: 'workspaces/harnesses/opencode/bunfig.toml',
    text: '[install\nlinker = "isolated"\n',
  })
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain('not valid TOML')
})

test.each([
  ['missing [install]', ''],
  ['string install', 'install = "isolated"\n'],
  ['array install', 'install = []\n'],
])('checkBunfig flags %s', (_label, text) => {
  const findings = checkBunfig({file: 'bunfig.toml', text})
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain('missing or invalid [install] table')
})

test('checkBunfig flags missing or non-isolated linker', () => {
  const missing = checkBunfig({
    file: 'bunfig.toml',
    text: `[install]\nminimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}\n`,
  })
  expect(missing).toHaveLength(1)
  expect(missing[0]).toContain('[install].linker must be "isolated"')

  const hoisted = checkBunfig({
    file: 'bunfig.toml',
    text: `[install]\nlinker = "hoisted"\nminimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}\n`,
  })
  expect(hoisted).toHaveLength(1)
  expect(hoisted[0]).toContain('[install].linker must be "isolated"')
})

test.each([
  ['missing', '[install]\nlinker = "isolated"\n'],
  ['zero', '[install]\nlinker = "isolated"\nminimumReleaseAge = 0\n'],
  ['negative', '[install]\nlinker = "isolated"\nminimumReleaseAge = -1\n'],
  ['too low', '[install]\nlinker = "isolated"\nminimumReleaseAge = 86399\n'],
  ['non-integer', '[install]\nlinker = "isolated"\nminimumReleaseAge = 86400.5\n'],
  ['string', '[install]\nlinker = "isolated"\nminimumReleaseAge = "86400"\n'],
])('checkBunfig flags %s minimumReleaseAge', (_label, text) => {
  const findings = checkBunfig({file: 'bunfig.toml', text})
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain(
    `[install].minimumReleaseAge must be an integer >= ${MIN_RELEASE_AGE_SECONDS}`,
  )
})

test('checkBunfig flags non-finite minimumReleaseAge', () => {
  const findings = checkBunfig({
    file: 'bunfig.toml',
    text: '[install]\nlinker = "isolated"\nminimumReleaseAge = inf\n',
  })
  expect(findings).toHaveLength(1)
})

test('checkBunfig flags unexpected [install] keys', () => {
  const text = [
    '[install]',
    'linker = "isolated"',
    `minimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}`,
    'minimumReleaseAgeExcludes = ["@opencode/sdk"]',
    'registry = "https://evil.example"',
    '',
  ].join('\n')
  const findings = checkBunfig({file: 'bunfig.toml', text})
  expect(findings).toHaveLength(2)
  expect(findings[0]).toContain('unexpected [install].minimumReleaseAgeExcludes')
  expect(findings[1]).toContain('unexpected [install].registry')
})

test('checkBunfig accumulates both linker and minimumReleaseAge findings', () => {
  const findings = checkBunfig({
    file: 'bunfig.toml',
    text: '[install]\nlinker = "hoisted"\nminimumReleaseAge = 10\n',
  })
  expect(findings).toHaveLength(2)
  expect(findings[0]).toContain('[install].linker must be "isolated"')
  expect(findings[1]).toContain('[install].minimumReleaseAge must be an integer >= 86400')
})

test.each([
  ['package list', VALID_MANIFEST],
  ['empty list', '{"trustedDependencies": []}'],
])('checkManifest accepts %s', (_label, text) => {
  expect(checkManifest({file: 'package.json', text})).toEqual([])
})

test('checkManifest flags invalid JSON without throwing', () => {
  const findings = checkManifest({file: 'package.json', text: '{broken'})
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain('not valid JSON')
})

test.each([
  ['array', '[]'],
  ['null', 'null'],
  ['string', '"x"'],
])('checkManifest flags non-object JSON (%s)', (_label, text) => {
  const findings = checkManifest({file: 'package.json', text})
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain('must be a JSON object')
})

test.each([
  ['missing', '{"name": "fixture"}'],
  ['non-array string', '{"trustedDependencies": "workerd"}'],
  ['non-array object', '{"trustedDependencies": {}}'],
  ['number item', '{"trustedDependencies": [123]}'],
  ['empty string item', '{"trustedDependencies": [""]}'],
  ['whitespace item', '{"trustedDependencies": ["   "]}'],
])('checkManifest flags %s trustedDependencies', (_label, text) => {
  const findings = checkManifest({file: 'package.json', text})
  expect(findings).toHaveLength(1)
  expect(findings[0]).toContain('trustedDependencies must be an array of non-empty package names')
})

test('checkHarnessRoots accepts a valid single harness root', () => {
  withTempDir((harnessesDir) => {
    writeValidHarness(harnessesDir, 'opencode')
    expect(checkHarnessRoots({harnessesDir})).toEqual({
      roots: ['opencode'],
      findings: [],
    })
  })
})

test('checkHarnessRoots checks multiple roots and flags only the broken one', () => {
  withTempDir((harnessesDir) => {
    writeValidHarness(harnessesDir, 'alpha')
    writeHarness({
      harnessesDir,
      name: 'beta',
      bunfig: '[install]\nlinker = "hoisted"\nminimumReleaseAge = 86400\n',
      manifest: VALID_MANIFEST,
      lockfile: '{}\n',
    })
    const result = checkHarnessRoots({harnessesDir})
    expect(result.roots).toEqual(['alpha', 'beta'])
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toContain('workspaces/harnesses/beta/bunfig.toml')
  })
})

test('checkHarnessRoots flags missing bunfig.toml, package.json, bun.lock, and incomplete scaffold', () => {
  withTempDir((harnessesDir) => {
    writeHarness({harnessesDir, name: 'no-bunfig', manifest: VALID_MANIFEST, lockfile: '{}\n'})
    writeHarness({harnessesDir, name: 'no-manifest', bunfig: VALID_BUNFIG, lockfile: '{}\n'})
    writeHarness({harnessesDir, name: 'no-lock', bunfig: VALID_BUNFIG, manifest: VALID_MANIFEST})
    const scaffoldSrc = join(harnessesDir, 'scaffold', 'src')
    mkdirSync(scaffoldSrc, {recursive: true})
    writeFileSync(join(scaffoldSrc, 'index.ts'), 'export {}\n')

    const result = checkHarnessRoots({harnessesDir})
    expect(result.roots).toEqual(['no-bunfig', 'no-lock', 'no-manifest', 'scaffold'])
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/no-bunfig/bunfig.toml: missing'),
    )
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/no-manifest/package.json: missing'),
    )
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/no-lock/bun.lock: missing'),
    )
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/scaffold/bunfig.toml: missing'),
    )
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/scaffold/package.json: missing'),
    )
    expect(result.findings).toContainEqual(
      expect.stringContaining('workspaces/harnesses/scaffold/bun.lock: missing'),
    )
  })
})

test('checkHarnessRoots skips stray top-level regular files and deleted candidates', () => {
  withTempDir((harnessesDir) => {
    writeFileSync(join(harnessesDir, 'README.md'), '# Harnesses\n')
    writeValidHarness(harnessesDir, 'opencode')
    const result = checkHarnessRoots({
      harnessesDir,
      candidates: ['README.md', 'deleted-root', 'opencode'],
    })
    expect(result).toEqual({
      roots: ['opencode'],
      findings: [],
    })
  })
})

test('checkHarnessRoots flags symlinks for harness directory and required files', () => {
  withTempDir((dir) => {
    const harnessesDir = join(dir, 'harnesses')
    const externalDir = join(dir, 'external')
    mkdirSync(harnessesDir, {recursive: true})
    mkdirSync(externalDir, {recursive: true})
    writeFileSync(join(externalDir, 'bunfig.toml'), VALID_BUNFIG)
    writeFileSync(join(externalDir, 'package.json'), VALID_MANIFEST)
    writeFileSync(join(externalDir, 'bun.lock'), '{}\n')

    symlinkSync(externalDir, join(harnessesDir, 'linked-dir'))
    const linkedFiles = join(harnessesDir, 'linked-files')
    mkdirSync(linkedFiles, {recursive: true})
    symlinkSync(join(externalDir, 'bunfig.toml'), join(linkedFiles, 'bunfig.toml'))
    symlinkSync(join(externalDir, 'package.json'), join(linkedFiles, 'package.json'))
    symlinkSync(join(externalDir, 'bun.lock'), join(linkedFiles, 'bun.lock'))

    const result = checkHarnessRoots({harnessesDir})
    expect(result.roots).toEqual(['linked-files'])
    expect(result.findings).toEqual([
      'workspaces/harnesses/linked-dir: must be a directory, not a symlink',
      'workspaces/harnesses/linked-files/bunfig.toml: must be a regular file, not a symlink',
      'workspaces/harnesses/linked-files/package.json: must be a regular file, not a symlink',
      'workspaces/harnesses/linked-files/bun.lock: must be a regular file, not a symlink',
    ])
  })
})

test('checkHarnessRoots flags zero harness roots for empty directory, empty candidates, or missing directory', () => {
  withTempDir((harnessesDir) => {
    expect(checkHarnessRoots({harnessesDir})).toEqual({
      roots: [],
      findings: ['workspaces/harnesses: expected at least one harness root, found 0'],
    })
    writeValidHarness(harnessesDir, 'opencode')
    expect(checkHarnessRoots({harnessesDir, candidates: []})).toEqual({
      roots: [],
      findings: ['workspaces/harnesses: expected at least one harness root, found 0'],
    })
    expect(checkHarnessRoots({harnessesDir: join(harnessesDir, 'missing')})).toEqual({
      roots: [],
      findings: ['workspaces/harnesses: expected at least one harness root, found 0'],
    })
  })
})
