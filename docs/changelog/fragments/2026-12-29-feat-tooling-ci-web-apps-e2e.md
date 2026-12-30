### feat(tooling): fan out local web-app Playwright suites in CI

`.depot/workflows/ci-web-apps.yml` now runs a `plan-e2e` job and fans out the `e2e` job across each
affected Playwright-enabled web app instead of testing `djf.io` alone. The workflow declares empty
top-level permissions, grants only `contents: read` to each job, and uses no secrets. Pull requests
that change only non-web-app workspaces produce an empty matrix and skip the `e2e` job.

`bin/plan-affected-apps.ts` adds the `e2e` plan kind and a per-kind policy table. For `e2e`, the
fallback plans every matrix app only on shared e2e tooling changes or unknown changed files, while
`bun.lock`, `turbo.jsonc`, and `globalDependencies` fan out through Turbo.
`.depot/workflows/ci-repo.yml` now triggers on `.depot/workflows/**`, so `bin-test` checks workflow
parity when a workflow file changes.

`workspaces/web-apps/apps/startchi.com/playwright.config.ts` moves its default Playwright port from
`4176` to `4177` to remove the collision with `forzamonica.com`.
