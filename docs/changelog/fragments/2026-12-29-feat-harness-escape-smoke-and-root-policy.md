### feat(harness): test escape attempts and enforce isolated install roots

`ReviewAgent` in `workspaces/harnesses/opencode/` now uses default-deny permissions. It sets
`CALLER_TOOL_PERMISSION = 'caller-tool'`, denies `*`, and allows only `caller-tool`. Caller tools
declare that permission beside `codemode: false`. The smoke suite adds `/smoke/escape`, which tests
calls to built-in `execute`, HTTP fetch, browser, subagent, shell, and file tools and checks that
the harness refuses every probe while `submit_answer` still runs.

The OpenCode harness install root sets `linker = "isolated"` in `bunfig.toml` and
`"trustedDependencies": ["workerd"]` in `package.json`. A virtual Vite plugin in `vite.config.ts`
replaces `src/effect-platform-node-shim.ts` and fails the build if
`@effect/platform-node/NodeHttpServerRequest` does not resolve.

`bin/check-harness-roots.ts` checks each harness install root under `workspaces/harnesses/` for
`bunfig.toml` (`linker = "isolated"` and `minimumReleaseAge >= 86400`), `package.json`
(`trustedDependencies`), and `bun.lock`. It runs in `mise` (`check:harness-roots`,
`check:harnesses`, and `check:all`) and in `.depot/workflows/ci-harnesses.yml`.
