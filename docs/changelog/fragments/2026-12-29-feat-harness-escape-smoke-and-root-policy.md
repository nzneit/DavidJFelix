### feat(harness): test escape attempts and enforce isolated install roots

`ReviewAgent` in `workspaces/harnesses/opencode/` now uses default-deny permissions. It sets
`CALLER_TOOL_PERMISSION = 'caller-tool'`, denies `*`, and allows only `caller-tool`. Caller tools
declare that permission beside `codemode: false`. The smoke suite adds `/smoke/escape` to probe
`execute`, HTTP fetch, browser, subagent, shell, `bash`, and file tools. It checks that the harness
refuses every probe and still runs `submit_answer`.

The install root for the OpenCode harness sets `linker = "isolated"` in `bunfig.toml` and
`"trustedDependencies": ["workerd"]` in `package.json`. A Vite plugin that serves a virtual module
in `vite.config.ts` replaces `src/effect-platform-node-shim.ts`. If
`@effect/platform-node/NodeHttpServerRequest` does not resolve or is external, the plugin fails the
build.

`bin/check-harness-roots.ts` checks each harness install root under `workspaces/harnesses/` for
`bunfig.toml` (`linker = "isolated"` and `minimumReleaseAge >= 86400`), `package.json`
(`trustedDependencies`), and `bun.lock`. It runs in `mise` (`check:harness-roots`,
`check:harnesses`, and `check:all`) and in `.depot/workflows/ci-harnesses.yml`.
