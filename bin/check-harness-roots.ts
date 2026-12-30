#!/usr/bin/env bun
// Check that each harness install root defines its own install policy without symlinks.
// Each harness stays outside the root workspace, so no root install policy guards it.

import {lstatSync, readdirSync, readFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {$} from 'bun'
import * as z from 'zod'

export const MIN_RELEASE_AGE_SECONDS = 86_400

const HARNESSES_DIR = 'workspaces/harnesses'
const HARNESSES_PREFIX = `${HARNESSES_DIR}/`
const ALLOWED_INSTALL_KEYS = new Set(['linker', 'minimumReleaseAge'])

const bunfigSchema = z.object({
  install: z.record(z.string(), z.json()).optional(),
})

const manifestSchema = z.object({
  trustedDependencies: z.json().optional(),
})

export function harnessCandidatesFromPaths(paths: readonly string[]): string[] {
  const candidates = new Set<string>()
  for (const rawPath of paths) {
    const trimmed = rawPath.trim()
    if (trimmed === '') {
      continue
    }
    const relative = trimmed.startsWith(HARNESSES_PREFIX)
      ? trimmed.slice(HARNESSES_PREFIX.length)
      : trimmed
    const segment = relative.split('/')[0]
    if (segment !== '') {
      candidates.add(segment)
    }
  }
  return [...candidates].toSorted()
}

export interface CheckBunfigParams {
  readonly file: string
  readonly text: string
}

export function checkBunfig({file, text}: CheckBunfigParams): string[] {
  let data: unknown
  try {
    data = Bun.TOML.parse(text)
  } catch (error) {
    return [`${file}: not valid TOML -- ${String(error)}`]
  }
  const parsed = bunfigSchema.safeParse(data)
  if (!parsed.success || parsed.data.install === undefined) {
    return [
      `${file}: missing or invalid [install] table -- set linker = "isolated" and minimumReleaseAge >= ${MIN_RELEASE_AGE_SECONDS}`,
    ]
  }
  const {install} = parsed.data
  const findings: string[] = []
  for (const key of Object.keys(install)) {
    if (!ALLOWED_INSTALL_KEYS.has(key)) {
      findings.push(
        `${file}: unexpected [install].${key} -- only linker and minimumReleaseAge are allowed`,
      )
    }
  }
  if (install.linker !== 'isolated') {
    findings.push(`${file}: [install].linker must be "isolated" -- set linker = "isolated"`)
  }
  const releaseAge = install.minimumReleaseAge
  const hasValidReleaseAge =
    typeof releaseAge === 'number' &&
    Number.isInteger(releaseAge) &&
    releaseAge >= MIN_RELEASE_AGE_SECONDS
  if (!hasValidReleaseAge) {
    findings.push(
      `${file}: [install].minimumReleaseAge must be an integer >= ${MIN_RELEASE_AGE_SECONDS} -- set minimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}`,
    )
  }
  return findings
}

export interface CheckManifestParams {
  readonly file: string
  readonly text: string
}

export function checkManifest({file, text}: CheckManifestParams): string[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return [`${file}: not valid JSON -- ${String(error)}`]
  }
  const parsed = manifestSchema.safeParse(data)
  if (!parsed.success) {
    return [`${file}: manifest must be a JSON object`]
  }
  const {trustedDependencies} = parsed.data
  const hasValidTrustedDependencies =
    Array.isArray(trustedDependencies) &&
    trustedDependencies.every((item) => typeof item === 'string' && item.trim() !== '')
  if (!hasValidTrustedDependencies) {
    return [
      `${file}: trustedDependencies must be an array of non-empty package names -- set "trustedDependencies": [] or list only trusted packages`,
    ]
  }
  return []
}

interface RequiredFileCheck {
  readonly name: string
  readonly hint: string
  readonly check?: (params: {readonly file: string; readonly text: string}) => string[]
}

const REQUIRED_FILES: readonly RequiredFileCheck[] = [
  {
    name: 'bunfig.toml',
    hint: `add bunfig.toml with [install] linker = "isolated" and minimumReleaseAge = ${MIN_RELEASE_AGE_SECONDS}`,
    check: checkBunfig,
  },
  {
    name: 'package.json',
    hint: 'add package.json with "trustedDependencies"',
    check: checkManifest,
  },
  {
    name: 'bun.lock',
    hint: 'run bun install inside the harness directory and commit bun.lock',
  },
]

function resolveCandidateNames(
  harnessesDir: string,
  candidates: readonly string[] | undefined,
): readonly string[] {
  if (candidates !== undefined) {
    return candidates
  }
  const dirStat = lstatSync(harnessesDir, {throwIfNoEntry: false})
  if (dirStat?.isDirectory() === true) {
    return readdirSync(harnessesDir).toSorted()
  }
  return []
}

function checkRootDirectory(rootPath: string, displayRoot: string): string[] {
  const findings: string[] = []
  for (const required of REQUIRED_FILES) {
    const filePath = join(rootPath, required.name)
    const displayFile = join(displayRoot, required.name)
    const fileStat = lstatSync(filePath, {throwIfNoEntry: false})
    if (fileStat === undefined) {
      findings.push(`${displayFile}: missing -- ${required.hint}`)
      continue
    }
    if (fileStat.isSymbolicLink()) {
      findings.push(`${displayFile}: must be a regular file, not a symlink`)
      continue
    }
    if (!fileStat.isFile()) {
      findings.push(`${displayFile}: must be a regular file`)
      continue
    }
    if (required.check !== undefined) {
      findings.push(...required.check({file: displayFile, text: readFileSync(filePath, 'utf8')}))
    }
  }
  return findings
}

export interface CheckHarnessRootsParams {
  readonly harnessesDir: string
  readonly candidates?: readonly string[]
  readonly displayDir?: string
}

export interface CheckHarnessRootsResult {
  readonly roots: readonly string[]
  readonly findings: readonly string[]
}

export function checkHarnessRoots({
  harnessesDir,
  candidates,
  displayDir = HARNESSES_DIR,
}: CheckHarnessRootsParams): CheckHarnessRootsResult {
  const names = resolveCandidateNames(harnessesDir, candidates)
  const roots: string[] = []
  const findings: string[] = []
  for (const name of names) {
    const rootPath = join(harnessesDir, name)
    const displayRoot = join(displayDir, name)
    const stat = lstatSync(rootPath, {throwIfNoEntry: false})
    if (stat === undefined) {
      continue
    }
    if (stat.isSymbolicLink()) {
      findings.push(`${displayRoot}: must be a directory, not a symlink`)
      continue
    }
    if (!stat.isDirectory()) {
      continue
    }
    roots.push(name)
    findings.push(...checkRootDirectory(rootPath, displayRoot))
  }
  if (roots.length === 0) {
    findings.push(`${displayDir}: expected at least one harness root, found 0`)
  }
  return {roots, findings}
}

if (import.meta.main) {
  const repoRoot = resolve(import.meta.dir, '..')
  const paths = (
    await $`git ls-files --cached --others --exclude-standard -- workspaces/harnesses`
      .cwd(repoRoot)
      .text()
  ).split('\n')
  const {roots, findings} = checkHarnessRoots({
    harnessesDir: join(repoRoot, HARNESSES_DIR),
    candidates: harnessCandidatesFromPaths(paths),
  })
  if (findings.length > 0) {
    console.error(`check-harness-roots: ${findings.length} finding(s)`)
    for (const finding of findings) {
      console.error(`  ${finding}`)
    }
    process.exit(1)
  }
  console.log(`check-harness-roots: ok -- ${roots.length} harness root(s)`)
}
