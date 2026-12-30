import {expect, test} from 'bun:test'
import {basename} from 'node:path'
import {
  type PlanAffectedParams,
  APPS_DIR,
  SHARED_DEPLOY_TOOLING,
  SHARED_E2E_TOOLING,
  WEB_APP_TARGETS,
  type WebAppTarget,
  isUsableScmBase,
  parseAffectedPaths,
  parsePlanKind,
  planAffected,
  planAffectedOrAll,
} from './plan-affected-apps'

const target = (overrides: Partial<WebAppTarget> = {}): WebAppTarget => ({
  dir: 'example.com',
  worker: 'example-com',
  smokeRoutes: '/',
  cli: 'cf',
  preview: 'matrix',
  deploy: 'matrix',
  snapshots: 'matrix',
  e2e: 'matrix',
  envSuffix: 'EXAMPLE_COM',
  devMode: '',
  d1DatabaseId: '',
  devD1DatabaseId: '',
  productionUrl: '',
  probes: [],
  ...overrides,
})

test('selects only the apps turbo reported as affected', () => {
  const targets = [target({dir: 'djf.io'}), target({dir: 'ravrun'})]

  expect(planAffected({affectedPaths: [`${APPS_DIR}/ravrun`], kind: 'preview', targets})).toEqual([
    {...targets[1], mode: ''},
  ])
})

test('previews an app with a dev mode as its dev worker only', () => {
  // A preview must be a version of the dev worker so it never runs against
  // production's secrets: revision.city's GitHub App for the proxied sign-in,
  // monicandavid.com's session-signing key.
  const targets = [target({devMode: 'dev'})]

  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind: 'preview', targets}),
  ).toEqual([{...targets[0], worker: 'example-com-dev', mode: 'dev'}])
})

test('deploys an app with a dev mode as both workers', () => {
  // The dev worker's stable URL is the OAuth proxy for previews, so it has to
  // keep tracking main alongside the production deploy.
  const targets = [target({devMode: 'dev'})]

  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind: 'deploy', targets}),
  ).toEqual([
    {...targets[0], mode: ''},
    {...targets[0], worker: 'example-com-dev', mode: 'dev'},
  ])
})

test('refreshes the screenshots of an app with a dev mode once, from a production build', () => {
  const targets = [target({devMode: 'dev'})]

  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind: 'snapshots', targets}),
  ).toEqual([{...targets[0], mode: '', productionUrl: '', probes: []}])
})

test('runs e2e for an app with a dev mode once as its default worker with no smoke fields', () => {
  const targets = [
    target({
      devMode: 'dev',
      productionUrl: 'https://example.com',
      probes: [{method: 'POST', path: '/hook', status: 401}],
    }),
  ]

  expect(planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind: 'e2e', targets})).toEqual([
    {...targets[0], worker: 'example-com', mode: '', productionUrl: '', probes: []},
  ])
})

test.each([
  {label: '"preview"', input: 'preview', expected: 'preview'},
  {label: '"deploy"', input: 'deploy', expected: 'deploy'},
  {label: '"snapshots"', input: 'snapshots', expected: 'snapshots'},
  {label: '"e2e"', input: 'e2e', expected: 'e2e'},
  {label: 'undefined', input: undefined, expected: undefined},
  {label: '""', input: '', expected: undefined},
  {label: '"invalid"', input: 'invalid', expected: undefined},
])('parsePlanKind returns $expected for $label', ({input, expected}) => {
  expect(parsePlanKind(input)).toBe(expected)
})

test('keeps the production D1 database off a dev worker that binds none', () => {
  // The deploy applies migrations for the entry's database. A dev worker that
  // binds no D1 must not apply production's migrations again.
  const targets = [target({devMode: 'dev', d1DatabaseId: 'example-id'})]

  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind: 'deploy', targets}).map(
      (entry) => entry.d1DatabaseId,
    ),
  ).toEqual(['example-id', ''])
})

test('gives the dev entry the D1 database of the dev worker', () => {
  const targets = [
    target({devMode: 'dev', d1DatabaseId: 'production-id', devD1DatabaseId: 'dev-id'}),
  ]
  const databaseIds = (kind: PlanAffectedParams['kind']) =>
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind, targets}).map(
      (entry) => entry.d1DatabaseId,
    )

  expect(databaseIds('deploy')).toEqual(['production-id', 'dev-id'])
  expect(databaseIds('preview')).toEqual(['dev-id'])
})

const urls = (params: Omit<PlanAffectedParams, 'affectedPaths'>) =>
  planAffected({affectedPaths: [`${APPS_DIR}/example.com`], ...params}).map(
    (entry) => entry.productionUrl,
  )

test('keeps the production URL on the production deploy entry only', () => {
  // The deploy smokes the entry's production URL. The dev worker and the
  // previews do not serve the custom domain, so their entries must skip it.
  const withDev = [target({devMode: 'dev', productionUrl: 'https://example.com'})]
  const productionOnly = [target({productionUrl: 'https://example.com'})]

  expect(urls({kind: 'deploy', targets: withDev})).toEqual(['https://example.com', ''])
  expect(urls({kind: 'deploy', targets: productionOnly})).toEqual(['https://example.com'])
  expect(urls({kind: 'preview', targets: withDev})).toEqual([''])
  expect(urls({kind: 'preview', targets: productionOnly})).toEqual([''])
})

test('keeps the probes on the production deploy entry only', () => {
  // The dev worker binds no review Workflow, so its webhook answers 503 by
  // design, and previews do not serve the custom domain.
  const probes = [{method: 'POST', path: '/hook', status: 401}]
  const withDev = [target({devMode: 'dev', productionUrl: 'https://example.com', probes})]
  const plannedProbes = (kind: 'preview' | 'deploy') =>
    planAffected({affectedPaths: [`${APPS_DIR}/example.com`], kind, targets: withDev}).map(
      (entry) => entry.probes,
    )

  expect(plannedProbes('deploy')).toEqual([probes, []])
  expect(plannedProbes('preview')).toEqual([[]])
})

test('probes revision.city production sign-in and the review webhook', () => {
  const deploy = planAffected({affectedPaths: [`${APPS_DIR}/revision.city`], kind: 'deploy'})
  const production = deploy.find((entry) => entry.worker === 'revision-city')

  expect(
    production?.probes.map((probe) => `${probe.method} ${probe.path} ${probe.status}`),
  ).toEqual(['GET /api/auth/github/config 200', 'POST /api/github/webhook 401'])
  expect(WEB_APP_TARGETS.filter((app) => app.probes.length > 0).map((app) => app.dir)).toEqual([
    'revision.city',
  ])
})

test('smokes the revision.city home page, the diff viewer and the inbox', () => {
  const revisionCity = WEB_APP_TARGETS.find((app) => app.dir === 'revision.city')

  expect(revisionCity?.smokeRoutes.split(',')).toEqual(['/', '/diffs', '/inbox'])
})

test('skips apps that opt out of the shared matrix for that kind', () => {
  // An app whose preview has its own lifecycle opts out of the shared matrix
  // for preview only, while still deploying through the matrix.
  const onvibes = target({dir: 'onvibes.org', preview: 'none', deploy: 'matrix'})
  const targets = [onvibes]

  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/onvibes.org`], kind: 'preview', targets}),
  ).toEqual([])
  expect(
    planAffected({affectedPaths: [`${APPS_DIR}/onvibes.org`], kind: 'deploy', targets}),
  ).toEqual([{...onvibes, mode: ''}])
})

test('ignores affected packages that are not deployable apps', () => {
  // A packages/theme change reaches the matrix only through the consumers
  // turbo also marks affected -- never as a target of its own.
  const targets = [target({dir: 'djf.io'})]

  expect(
    planAffected({affectedPaths: ['workspaces/web-apps/packages/theme'], kind: 'deploy', targets}),
  ).toEqual([])
})

test('returns nothing when no app is affected', () => {
  expect(planAffected({affectedPaths: [], kind: 'deploy', targets: [target()]})).toEqual([])
})

test('plans every matrix app when only shared deploy tooling changed', () => {
  // A change to repo-root tooling affects no app in turbo's graph, but it can
  // change every build, so every app previews and deploys with it.
  const targets = [
    target({dir: 'djf.io'}),
    target({dir: 'onvibes.org', preview: 'none'}),
    target({dir: 'ravrun'}),
  ]
  const changedFiles = ['bin/smoke-url.ts']

  const preview = planAffectedOrAll({affectedPaths: [], changedFiles, kind: 'preview', targets})
  expect(preview.everyAppReason).toBe('shared deploy tooling changed')
  expect(preview.apps.map((app) => app.dir)).toEqual(['djf.io', 'ravrun'])

  const deploy = planAffectedOrAll({affectedPaths: [], changedFiles, kind: 'deploy', targets})
  expect(deploy.everyAppReason).toBe('shared deploy tooling changed')
  expect(deploy.apps.map((app) => app.dir)).toEqual(['djf.io', 'onvibes.org', 'ravrun'])
})

test('plans only the affected app when one is affected', () => {
  const targets = [target({dir: 'djf.io'}), target({dir: 'ravrun'})]

  const {apps, everyAppReason} = planAffectedOrAll({
    affectedPaths: [`${APPS_DIR}/djf.io`],
    changedFiles: [`${APPS_DIR}/djf.io/src/pages/index.astro`],
    kind: 'preview',
    targets,
  })
  expect(everyAppReason).toBe('')
  expect(apps.map((app) => app.dir)).toEqual(['djf.io'])
})

const ravrunFile = `${APPS_DIR}/ravrun/src/main.tsx`
const f311xFile = `${APPS_DIR}/f311x/src/main.tsx`

test.each([
  {
    change: 'a shared package and the app that uses it',
    changedFiles: ['workspaces/web-apps/packages/theme/src/index.ts'],
    affectedPaths: ['workspaces/web-apps/packages/theme', `${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  // Turbo diffs the lockfile and marks only the apps whose dependencies moved.
  {
    change: 'the root lockfile',
    changedFiles: ['bun.lock'],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  {
    change: 'shared deploy tooling and an app',
    changedFiles: ['.depot/actions/setup-web-apps/action.yml', ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['djf.io', 'ravrun'],
    everyAppReason: 'shared deploy tooling changed',
  },
  {
    change: 'shared deploy tooling and f311x',
    changedFiles: ['bin/plan-affected-apps.ts', f311xFile],
    affectedPaths: [`${APPS_DIR}/f311x`],
    dirs: ['djf.io', 'ravrun'],
    everyAppReason: 'shared deploy tooling changed',
  },
  // The plan cannot tell docs from a repo-root input of every build.
  {
    change: 'docs only',
    changedFiles: ['docs/projects.md'],
    affectedPaths: [],
    dirs: ['djf.io', 'ravrun'],
    everyAppReason: 'no app affected',
  },
  // A tooling change can hide in files that git cannot list.
  {
    change: 'files that git cannot list',
    changedFiles: undefined,
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['djf.io', 'ravrun'],
    everyAppReason: 'changed files unknown',
  },
])(
  'plans the apps for a change to $change',
  ({changedFiles, affectedPaths, dirs, everyAppReason}) => {
    const targets = [
      target({dir: 'djf.io'}),
      target({dir: 'f311x', preview: 'none', deploy: 'none'}),
      target({dir: 'ravrun'}),
    ]

    const plan = planAffectedOrAll({affectedPaths, changedFiles, kind: 'deploy', targets})
    expect(plan.apps.map((app) => app.dir)).toEqual([...dirs])
    expect(plan.everyAppReason).toBe(everyAppReason)
  },
)

test('plans nothing when only an app outside the matrix is affected', () => {
  // f311x previews and deploys through its own workflow. A change to it is not
  // a tooling change, so it must not preview or deploy every other app.
  const targets = [target({dir: 'f311x', preview: 'none', deploy: 'none'}), target({dir: 'ravrun'})]

  for (const kind of ['preview', 'deploy'] as const) {
    expect(
      planAffectedOrAll({
        affectedPaths: [`${APPS_DIR}/f311x`],
        changedFiles: [f311xFile],
        kind,
        targets,
      }),
    ).toEqual({apps: [], ownWorkflowApps: [], everyAppReason: ''})
  }
})

const f311xPreview = '.depot/workflows/cd-preview-f311x.yml'
const f311xDeploy = '.depot/workflows/cd-deploy-f311x.yml'

test.each([
  {
    change: 'f311x',
    changedFiles: [f311xFile],
    affectedPaths: [`${APPS_DIR}/f311x`],
    dirs: [],
    isPlanned: true,
  },
  // Turbo reports the package and every app that depends on it.
  {
    change: 'a package that f311x uses',
    changedFiles: ['workspaces/web-apps/packages/og/src/index.ts'],
    affectedPaths: ['workspaces/web-apps/packages/og', `${APPS_DIR}/djf.io`, `${APPS_DIR}/f311x`],
    dirs: ['djf.io'],
    isPlanned: true,
  },
  {
    change: 'shared deploy tooling',
    changedFiles: ['bin/smoke-url.ts'],
    affectedPaths: [],
    dirs: ['djf.io', 'ravrun'],
    isPlanned: true,
  },
  {
    change: 'docs only',
    changedFiles: ['docs/projects.md'],
    affectedPaths: [],
    dirs: ['djf.io', 'ravrun'],
    isPlanned: true,
  },
  {
    change: 'files that git cannot list',
    changedFiles: undefined,
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['djf.io', 'ravrun'],
    isPlanned: true,
  },
  {
    change: 'another app',
    changedFiles: [ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    isPlanned: false,
  },
  // Turbo reports no app for a workflow file.
  {
    change: 'the f311x preview workflow',
    changedFiles: [f311xPreview],
    affectedPaths: [],
    dirs: [],
    isPlanned: true,
  },
  {
    change: 'the f311x deploy workflow',
    changedFiles: [f311xDeploy],
    affectedPaths: [],
    dirs: [],
    isPlanned: true,
  },
])(
  'plans f311x in its own workflows for a change to $change',
  ({changedFiles, affectedPaths, dirs, isPlanned}) => {
    const targets = [
      target({dir: 'djf.io'}),
      target({dir: 'f311x', preview: f311xPreview, deploy: f311xDeploy}),
      target({dir: 'ravrun'}),
    ]

    for (const kind of ['preview', 'deploy'] as const) {
      const plan = planAffectedOrAll({affectedPaths, changedFiles, kind, targets})
      expect(plan.apps.map((app) => app.dir)).toEqual([...dirs])
      expect(plan.ownWorkflowApps).toEqual([{dir: 'f311x', isPlanned}])
    }
  },
)

const e2eTargets = [
  target({dir: 'alchemy-state-viewer', preview: 'none', snapshots: 'none', e2e: 'none'}),
  target({dir: 'djf.io'}),
  target({dir: 'f311x', preview: f311xPreview, deploy: f311xDeploy}),
  target({dir: 'ravrun'}),
]

test.each([
  {
    change: 'a single Playwright-enabled app',
    kind: 'e2e' as const,
    changedFiles: [ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  {
    change: 'f311x',
    kind: 'e2e' as const,
    changedFiles: [f311xFile],
    affectedPaths: [`${APPS_DIR}/f311x`],
    dirs: ['f311x'],
    everyAppReason: '',
  },
  {
    change: 'a shared web-app package affecting a subset of apps',
    kind: 'e2e' as const,
    changedFiles: ['workspaces/web-apps/packages/theme/src/index.ts'],
    affectedPaths: [
      'workspaces/web-apps/packages/theme',
      `${APPS_DIR}/djf.io`,
      `${APPS_DIR}/ravrun`,
    ],
    dirs: ['djf.io', 'ravrun'],
    everyAppReason: '',
  },
  {
    change: 'alchemy-state-viewer',
    kind: 'e2e' as const,
    changedFiles: [`${APPS_DIR}/alchemy-state-viewer/src/index.ts`],
    affectedPaths: [`${APPS_DIR}/alchemy-state-viewer`],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'non-web-app workspaces and a changelog fragment',
    kind: 'e2e' as const,
    changedFiles: [
      'workspaces/services/example/src/index.ts',
      'workspaces/joy-of-react/example/src/index.ts',
      'workspaces/advent-of-code/2020/day-01/typescript/index.ts',
      'docs/changelog/fragments/example.md',
    ],
    affectedPaths: [
      'workspaces/services/example',
      'workspaces/joy-of-react/example',
      'workspaces/advent-of-code/2020/day-01/typescript',
    ],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'lint config and oxlint plugin with no affected apps',
    kind: 'e2e' as const,
    changedFiles: [
      '.config/oxlint-base.jsonc',
      'workspaces/web-apps/packages/oxlint-plugin/index.ts',
    ],
    affectedPaths: ['workspaces/web-apps/packages/oxlint-plugin'],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'bin/install-playwright-deps.ts',
    kind: 'e2e' as const,
    changedFiles: ['bin/install-playwright-deps.ts'],
    affectedPaths: [],
    dirs: ['djf.io', 'f311x', 'ravrun'],
    everyAppReason: 'shared e2e tooling changed',
  },
  {
    change: '.depot/workflows/ci-web-apps.yml',
    kind: 'e2e' as const,
    changedFiles: ['.depot/workflows/ci-web-apps.yml'],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['djf.io', 'f311x', 'ravrun'],
    everyAppReason: 'shared e2e tooling changed',
  },
  {
    change: '.depot/actions/setup-playwright/action.yml',
    kind: 'e2e' as const,
    changedFiles: ['.depot/actions/setup-playwright/action.yml'],
    affectedPaths: [],
    dirs: ['djf.io', 'f311x', 'ravrun'],
    everyAppReason: 'shared e2e tooling changed',
  },
  {
    change: 'unknown changed files with no affected apps',
    kind: 'e2e' as const,
    changedFiles: undefined,
    affectedPaths: [],
    dirs: ['djf.io', 'f311x', 'ravrun'],
    everyAppReason: 'changed files unknown',
  },
  {
    change: 'unknown changed files with an affected app',
    kind: 'e2e' as const,
    changedFiles: undefined,
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['djf.io', 'f311x', 'ravrun'],
    everyAppReason: 'changed files unknown',
  },
  {
    change: 'bin/smoke-url.ts alone for e2e',
    kind: 'e2e' as const,
    changedFiles: ['bin/smoke-url.ts'],
    affectedPaths: [],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'bin/smoke-url.ts with one app for e2e',
    kind: 'e2e' as const,
    changedFiles: ['bin/smoke-url.ts', ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  {
    change: 'cd-preview-web-apps.yml alone for e2e',
    kind: 'e2e' as const,
    changedFiles: ['.depot/workflows/cd-preview-web-apps.yml'],
    affectedPaths: [],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'cd-preview-web-apps.yml with one app for e2e',
    kind: 'e2e' as const,
    changedFiles: ['.depot/workflows/cd-preview-web-apps.yml', ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  {
    change: 'f311x preview workflow and a non-web-app service for e2e',
    kind: 'e2e' as const,
    changedFiles: [f311xPreview, 'workspaces/services/example/src/index.ts'],
    affectedPaths: [],
    dirs: [],
    everyAppReason: '',
  },
  {
    change: 'f311x preview workflow and another app for e2e',
    kind: 'e2e' as const,
    changedFiles: [f311xPreview, ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
  {
    change: 'f311x preview workflow and another app for snapshots',
    kind: 'snapshots' as const,
    changedFiles: [f311xPreview, ravrunFile],
    affectedPaths: [`${APPS_DIR}/ravrun`],
    dirs: ['ravrun'],
    everyAppReason: '',
  },
])(
  'plans $kind apps for $change without cross-workflow leakage',
  ({kind, changedFiles, affectedPaths, dirs, everyAppReason}) => {
    const plan = planAffectedOrAll({affectedPaths, changedFiles, kind, targets: e2eTargets})
    expect(plan.apps.map((app) => app.dir)).toEqual([...dirs])
    expect(plan.ownWorkflowApps).toEqual([])
    expect(plan.everyAppReason).toBe(everyAppReason)
  },
)

test('does not fan out deploy when ci-web-apps.yml changes with one app', () => {
  const plan = planAffectedOrAll({
    affectedPaths: [`${APPS_DIR}/ravrun`],
    changedFiles: ['.depot/workflows/ci-web-apps.yml', ravrunFile],
    kind: 'deploy',
    targets: e2eTargets,
  })
  expect(plan.apps.map((app) => app.dir)).toEqual(['ravrun'])
  expect(plan.ownWorkflowApps).toEqual([{dir: 'f311x', isPlanned: false}])
  expect(plan.everyAppReason).toBe('')
})

test('plans all 11 Playwright-enabled apps once in default mode for shared e2e tooling', () => {
  const plan = planAffectedOrAll({
    affectedPaths: [],
    changedFiles: [SHARED_E2E_TOOLING[0]],
    kind: 'e2e',
  })
  const dirs = plan.apps.map((app) => app.dir)
  const workers = plan.apps.map((app) => app.worker)

  expect(plan.everyAppReason).toBe('shared e2e tooling changed')
  expect(plan.ownWorkflowApps).toEqual([])
  expect(plan.apps).toHaveLength(11)
  expect(dirs).toContain('f311x')
  expect(dirs).not.toContain('alchemy-state-viewer')
  expect(workers.filter((worker) => worker === 'revision-city')).toHaveLength(1)
  expect(workers.filter((worker) => worker === 'monicandavid-com')).toHaveLength(1)
  expect(plan.apps.every((app) => app.mode === '')).toBe(true)
})

test('plans every matrix app when only a shared package is affected', () => {
  // A package that no app depends on reaches no app in turbo's graph, the same
  // as a repo-root tooling change.
  const targets = [target({dir: 'ravrun'})]

  const {apps, everyAppReason} = planAffectedOrAll({
    affectedPaths: ['workspaces/web-apps/packages/theme'],
    changedFiles: ['workspaces/web-apps/packages/theme/src/index.ts'],
    kind: 'deploy',
    targets,
  })
  expect(everyAppReason).toBe('no app affected')
  expect(apps.map((app) => app.dir)).toEqual(['ravrun'])
})

test('every app keeps its dev worker shape when every app is planned', () => {
  // The registry's dev-mode apps still preview as their dev worker only, and
  // still deploy as both workers.
  const preview = planAffectedOrAll({affectedPaths: [], changedFiles: [], kind: 'preview'})
  expect(preview.apps.map((app) => app.worker)).toContain('revision-city-dev')
  expect(preview.apps.map((app) => app.worker)).not.toContain('revision-city')

  const deploy = planAffectedOrAll({affectedPaths: [], changedFiles: [], kind: 'deploy'})
  expect(deploy.apps.map((app) => app.worker)).toEqual(
    expect.arrayContaining(['revision-city', 'revision-city-dev']),
  )
})

test('parses turbo ls output past its version banner', () => {
  const stdout = [
    '• turbo 2.10.8',
    JSON.stringify({
      packageManager: 'bun',
      packages: {
        count: 2,
        items: [
          {name: 'a', path: `${APPS_DIR}/djf.io`},
          {name: 'b', path: 'workspaces/web-apps/packages/theme'},
        ],
      },
    }),
  ].join('\n')

  expect(parseAffectedPaths(stdout)).toEqual([
    `${APPS_DIR}/djf.io`,
    'workspaces/web-apps/packages/theme',
  ])
})

test('treats output with no JSON payload as nothing affected', () => {
  expect(parseAffectedPaths('• turbo 2.10.8\n')).toEqual([])
})

test('rejects the all-zero base a first push carries, keeps a real sha', () => {
  expect(isUsableScmBase('0000000000000000000000000000000000000000')).toBe(false)
  expect(isUsableScmBase('')).toBe(false)
  expect(isUsableScmBase(undefined)).toBe(false)
  expect(isUsableScmBase('d2cd0c3')).toBe(true)
})

test('every registered app directory exists in the workspace', async () => {
  // Guards the registry against an app being renamed or removed without its
  // entry following -- the failure this replaces used to be a silent no-deploy.
  const found = await Promise.all(
    WEB_APP_TARGETS.map(async ({dir}) => ({
      dir,
      exists: await Bun.file(
        new URL(`../${APPS_DIR}/${dir}/package.json`, import.meta.url),
      ).exists(),
    })),
  )
  expect(found.filter(({exists}) => !exists).map(({dir}) => dir)).toEqual([])
})

test('registry covers every app in the workspace', async () => {
  const {readdirSync} = await import('node:fs')
  const dirs = readdirSync(new URL(`../${APPS_DIR}`, import.meta.url), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  expect(dirs.toSorted()).toEqual(WEB_APP_TARGETS.map((app) => app.dir).toSorted())
})

test('the screenshot bot covers exactly the apps with screenshot baselines', async () => {
  const baselines = new Bun.Glob('**/*-snapshots/')
  const found = await Promise.all(
    WEB_APP_TARGETS.map(async (app) => {
      const cwd = new URL(`../${APPS_DIR}/${app.dir}`, import.meta.url).pathname
      const folders = await Array.fromAsync(baselines.scan({cwd, onlyFiles: false}))
      const has = folders.some((path) => !path.includes('node_modules'))
      return {dir: app.dir, snapshots: has ? 'matrix' : 'none'}
    }),
  )
  expect(found).toEqual(WEB_APP_TARGETS.map(({dir, snapshots}) => ({dir, snapshots})))
})

test('e2e matrix covers the apps with a test:e2e script and Playwright config', async () => {
  const found = await Promise.all(
    WEB_APP_TARGETS.map(async (app) => {
      const pkg: unknown = await Bun.file(
        new URL(`../${APPS_DIR}/${app.dir}/package.json`, import.meta.url),
      ).json()
      const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : undefined
      return {
        dir: app.dir,
        hasScript: typeof scripts?.['test:e2e'] === 'string' && scripts['test:e2e'] !== '',
        hasConfig: await appFileExists(app.dir, 'playwright.config.ts'),
      }
    }),
  )
  expect(found).toEqual(
    WEB_APP_TARGETS.map((app) => ({
      dir: app.dir,
      hasScript: app.e2e === 'matrix',
      hasConfig: app.e2e === 'matrix',
    })),
  )
})

const PLAYWRIGHT_PORT_PATTERN =
  /^const PORT = (?:Number\(process\.env\.PLAYWRIGHT_PORT \?\? (\d+)\)|(\d+))$/m

test('every Playwright-enabled app uses a unique default port', async () => {
  const e2eApps = WEB_APP_TARGETS.filter((app) => app.e2e === 'matrix')
  const entries = await Promise.all(
    e2eApps.map(async (app) => {
      const text = await Bun.file(
        new URL(`../${APPS_DIR}/${app.dir}/playwright.config.ts`, import.meta.url),
      ).text()
      const match = PLAYWRIGHT_PORT_PATTERN.exec(text)
      const port = match?.[1] ?? match?.[2]
      return {dir: app.dir, port: port === undefined ? undefined : Number(port)}
    }),
  )
  const missing = entries.filter(({port}) => port === undefined).map(({dir}) => dir)
  expect(missing).toEqual([])
  expect(entries).toHaveLength(11)
  const ports = entries.map(({port}) => port)
  expect(new Set(ports).size).toBe(ports.length)
})

// The parts of an app's worker settings the registry must agree with.
interface WorkerSettings {
  readonly name: string
  readonly domains?: readonly unknown[]
  readonly env?: Readonly<Record<string, {readonly type: string; readonly id?: string}>>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

const isWorkerSettings = (value: unknown): value is WorkerSettings =>
  isRecord(value) && typeof value.name === 'string'

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const workflowPaths = async (name: string): Promise<readonly string[]> => {
  const file = Bun.file(new URL(`../.depot/workflows/${name}`, import.meta.url))
  const workflow: unknown = Bun.YAML.parse(await file.text())
  const triggers = isRecord(workflow) && isRecord(workflow.on) ? Object.values(workflow.on) : []
  return triggers.flatMap((trigger) =>
    isRecord(trigger) && isStringList(trigger.paths) ? trigger.paths : [],
  )
}

const workflowTriggerPaths = async (
  name: string,
  triggerName: 'push' | 'pull_request',
): Promise<readonly string[]> => {
  const file = Bun.file(new URL(`../.depot/workflows/${name}`, import.meta.url))
  const workflow: unknown = Bun.YAML.parse(await file.text())
  const trigger = isRecord(workflow) && isRecord(workflow.on) ? workflow.on[triggerName] : undefined
  return isRecord(trigger) && isStringList(trigger.paths) ? trigger.paths : []
}

const turboGlobalDependencies = async (): Promise<readonly string[]> => {
  const turbo: unknown = Bun.JSONC.parse(
    await Bun.file(new URL('../turbo.jsonc', import.meta.url)).text(),
  )
  return isRecord(turbo) && isStringList(turbo.globalDependencies) ? turbo.globalDependencies : []
}

const turboLintRootInputs = async (): Promise<readonly string[]> => {
  const turbo: unknown = Bun.JSONC.parse(
    await Bun.file(new URL('../turbo.jsonc', import.meta.url)).text(),
  )
  const tasks = isRecord(turbo) && isRecord(turbo.tasks) ? turbo.tasks : undefined
  const lint = isRecord(tasks) && isRecord(tasks.lint) ? tasks.lint : undefined
  const inputs = isRecord(lint) && isStringList(lint.inputs) ? lint.inputs : []
  const prefix = '$TURBO_ROOT$/'
  return inputs
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => entry.slice(prefix.length))
}

const nonWebAppWorkspaceGlobs = async (): Promise<readonly string[]> => {
  const pkg: unknown = await Bun.file(new URL('../package.json', import.meta.url)).json()
  const workspaces = isRecord(pkg) && isRecord(pkg.workspaces) ? pkg.workspaces : undefined
  const packages =
    isRecord(workspaces) && isStringList(workspaces.packages) ? workspaces.packages : []
  return packages
    .filter((entry) => !entry.startsWith('workspaces/web-apps/'))
    .map((entry) => (entry.endsWith('/*') ? `${entry.slice(0, -2)}/**` : `${entry}/**`))
}

test('shared deploy tooling is every workflow path that turbo does not track', async () => {
  // Turbo turns a change to a package, the lockfile, turbo.jsonc, or a global
  // dependency into affected apps by itself.
  const turboTracked = new Set([
    'workspaces/web-apps/**',
    'bun.lock',
    'turbo.jsonc',
    ...(await turboGlobalDependencies()),
  ])
  const paths = await Promise.all(
    ['cd-preview-web-apps.yml', 'cd-deploy-web-apps.yml'].map((name) => workflowPaths(name)),
  )
  const untracked = new Set(paths.flat().filter((path) => !turboTracked.has(path)))

  expect([...untracked].toSorted()).toEqual(SHARED_DEPLOY_TOOLING.toSorted())
})

const PLAN_KIND_INVOCATION_PATTERN = /bin\/plan-affected-apps\.ts[ \t]+(\S+)/g

test('every matrix workflow invokes plan-affected-apps with a valid kind', async () => {
  const {readdirSync} = await import('node:fs')
  const workflowDir = new URL('../.depot/workflows/', import.meta.url)
  const names = readdirSync(workflowDir)
    .filter((name) => name.endsWith('.yml'))
    .toSorted()
  const workflows = await Promise.all(
    names.map(async (name) => ({
      name,
      text: await Bun.file(new URL(name, workflowDir)).text(),
    })),
  )
  const matrixWorkflows = workflows.filter(
    ({text}) => text.includes('outputs.apps') && text.includes('bin/plan-affected-apps.ts'),
  )
  const matched = matrixWorkflows.map(({name, text}) => {
    const kinds = [...text.matchAll(PLAN_KIND_INVOCATION_PATTERN)].map((match) => match[1])
    for (const kind of kinds) {
      expect(parsePlanKind(kind)).toBeDefined()
    }
    expect(kinds).toHaveLength(1)
    return [name, kinds[0]]
  })

  expect(Object.fromEntries(matched)).toEqual({
    'bot-update-snapshots.yml': 'snapshots',
    'cd-deploy-web-apps.yml': 'deploy',
    'cd-preview-web-apps.yml': 'preview',
    'ci-web-apps.yml': 'e2e',
  })
})

test('ci-web-apps keeps push and pull_request paths identical and matches shared e2e tooling', async () => {
  const [pushPaths, pullRequestPaths, globalDependencies, nonWebAppGlobs, lintRootInputs] =
    await Promise.all([
      workflowTriggerPaths('ci-web-apps.yml', 'push'),
      workflowTriggerPaths('ci-web-apps.yml', 'pull_request'),
      turboGlobalDependencies(),
      nonWebAppWorkspaceGlobs(),
      turboLintRootInputs(),
    ])

  expect(pushPaths).toEqual(pullRequestPaths)
  expect(pushPaths.length).toBeGreaterThan(0)

  const nonE2ePaths = new Set([
    'workspaces/web-apps/**',
    'bun.lock',
    'turbo.jsonc',
    ...globalDependencies,
    ...nonWebAppGlobs,
    ...lintRootInputs,
  ])
  const remaining = pushPaths.filter((path) => !nonE2ePaths.has(path))

  expect(remaining.toSorted()).toEqual([...SHARED_E2E_TOOLING].toSorted())
})

const ownWorkflows = WEB_APP_TARGETS.flatMap((app) =>
  (['preview', 'deploy'] as const).flatMap((kind) =>
    app[kind] === 'matrix' || app[kind] === 'none' ? [] : [{dir: app.dir, kind, file: app[kind]}],
  ),
)

test('the registry names every workflow that plans one app, and it reads the plan', async () => {
  // A workflow that the registry does not name gets no output, so it never runs.
  const {readdirSync} = await import('node:fs')
  const workflowDir = new URL('../.depot/workflows/', import.meta.url)
  const workflows = await Promise.all(
    readdirSync(workflowDir).map(async (name) => ({
      file: `.depot/workflows/${name}`,
      text: await Bun.file(new URL(name, workflowDir)).text(),
    })),
  )
  const planning = workflows.filter(
    ({text}) => text.includes('bin/plan-affected-apps.ts') && !text.includes('outputs.apps'),
  )
  expect(planning.map(({file}) => file).toSorted()).toEqual(
    ownWorkflows.map(({file}) => file).toSorted(),
  )

  for (const {dir, kind, file} of ownWorkflows) {
    const text = workflows.find((workflow) => workflow.file === file)?.text ?? ''
    expect(text).toContain(`bun bin/plan-affected-apps.ts ${kind}`)
    expect(text).toContain(`steps.plan.outputs.${dir}`)
  }
})

test('an own workflow starts on every change that can plan its app', async () => {
  // The web-apps filters leave out the lint and format configs, but turbo
  // marks every app affected when a global dependency changes.
  const globalDependencies = await turboGlobalDependencies()
  const filters = await Promise.all(
    ownWorkflows.map(async ({kind, file}) => {
      const matrixFile = `.depot/workflows/cd-${kind}-web-apps.yml`
      const [own, matrix] = await Promise.all([
        workflowPaths(basename(file)),
        workflowPaths(basename(matrixFile)),
      ])
      const expected = new Set([
        ...matrix.filter((path) => path !== matrixFile),
        file,
        ...globalDependencies,
      ])
      return {paths: own.toSorted(), expected: [...expected].toSorted()}
    }),
  )
  for (const {paths, expected} of filters) {
    expect(paths).toEqual(expected)
  }
})

// The worker an app's cloudflare.config.ts resolves to in a mode, the way the
// build evaluates it. Undefined for an app without one (a wrangler app).
const configuredWorker = async (dir: string, mode: string): Promise<WorkerSettings | undefined> => {
  const file = new URL(`../${APPS_DIR}/${dir}/cloudflare.config.ts`, import.meta.url)
  if (!(await Bun.file(file).exists())) {
    return undefined
  }
  const module: unknown = await import(file.href)
  const config = isRecord(module) ? module.default : undefined
  const resolved: unknown = await (typeof config === 'function'
    ? config({mode, isPreview: false})
    : config)
  if (!isRecord(resolved) || !isWorkerSettings(resolved.worker)) {
    throw new Error(`${dir}/cloudflare.config.ts resolves to no worker in mode ${mode}`)
  }
  return resolved.worker
}

// The custom domains of an app's production worker, from whichever config the
// app deploys with.
const customDomains = async (app: WebAppTarget): Promise<string[]> => {
  if (app.cli === 'cf') {
    const worker = await configuredWorker(app.dir, 'production')
    return (worker?.domains ?? []).filter((domain) => typeof domain === 'string')
  }
  interface WranglerToml {
    readonly routes?: readonly {readonly pattern: string; readonly custom_domain?: boolean}[]
  }
  const file = Bun.file(new URL(`../${APPS_DIR}/${app.dir}/wrangler.toml`, import.meta.url))
  const config = (await file.exists()) ? (Bun.TOML.parse(await file.text()) as WranglerToml) : {}
  return (config.routes ?? []).filter((route) => route.custom_domain).map((route) => route.pattern)
}

const appFileExists = async (dir: string, name: string): Promise<boolean> =>
  Bun.file(new URL(`../${APPS_DIR}/${dir}/${name}`, import.meta.url)).exists()

test('every app keeps the config file of the CLI that deploys it', async () => {
  // `cf` reads cloudflare.config.ts and refuses a wrangler.toml beside it;
  // wrangler reads only wrangler.toml.
  const found = await Promise.all(
    WEB_APP_TARGETS.map(async (app) => ({
      dir: app.dir,
      cf: await appFileExists(app.dir, 'cloudflare.config.ts'),
      wrangler: await appFileExists(app.dir, 'wrangler.toml'),
    })),
  )
  expect(found).toEqual(
    WEB_APP_TARGETS.map((app) => ({
      dir: app.dir,
      cf: app.cli === 'cf',
      wrangler: app.cli === 'wrangler',
    })),
  )
})

test('registry names the worker that each mode of the app config builds', async () => {
  // The preview alias URL and the deploy target come from these names, so the
  // registry and the config must not drift apart.
  const cfApps = WEB_APP_TARGETS.filter((app) => app.cli === 'cf')
  const names = await Promise.all(
    cfApps.map(async (app) => ({
      dir: app.dir,
      production: (await configuredWorker(app.dir, 'production'))?.name,
      dev: app.devMode === '' ? '' : (await configuredWorker(app.dir, app.devMode))?.name,
    })),
  )
  expect(names).toEqual(
    cfApps.map((app) => ({
      dir: app.dir,
      production: app.worker,
      dev: app.devMode === '' ? '' : `${app.worker}-${app.devMode}`,
    })),
  )
})

const d1DatabaseIds = (worker: WorkerSettings | undefined) =>
  Object.values(worker?.env ?? {})
    .filter((binding) => binding.type === 'd1')
    .map((binding) => binding.id)

test('registry names the D1 database of every app with migrations', async () => {
  // The deploy applies the migrations in drizzle/ to the entry's database. An
  // app that binds a D1 database without a registry entry would deploy with
  // its migrations unapplied, which is the gap this field closes.
  const cfApps = WEB_APP_TARGETS.filter((app) => app.cli === 'cf')
  const databases = await Promise.all(
    cfApps.map(async (app) => {
      const journal = new URL(
        `../${APPS_DIR}/${app.dir}/drizzle/meta/_journal.json`,
        import.meta.url,
      )
      return {
        dir: app.dir,
        ids: d1DatabaseIds(await configuredWorker(app.dir, 'production')),
        devIds:
          app.devMode === '' ? [] : d1DatabaseIds(await configuredWorker(app.dir, app.devMode)),
        migrations: await Bun.file(journal).exists(),
      }
    }),
  )
  expect(databases).toEqual(
    cfApps.map((app) => ({
      dir: app.dir,
      ids: app.d1DatabaseId ? [app.d1DatabaseId] : [],
      devIds: app.devD1DatabaseId ? [app.devD1DatabaseId] : [],
      migrations: app.d1DatabaseId !== '',
    })),
  )
})

test('registry names the production URL of every app with a custom domain', async () => {
  // The deploy smokes this URL. It must be the first custom domain in the
  // app's config, so a domain added or removed there is not forgotten.
  const expected = await Promise.all(
    WEB_APP_TARGETS.map(async (app) => {
      const [domain] = await customDomains(app)
      return {dir: app.dir, productionUrl: domain ? `https://${domain}` : ''}
    }),
  )
  expect(WEB_APP_TARGETS.map(({dir, productionUrl}) => ({dir, productionUrl}))).toEqual(expected)
})
