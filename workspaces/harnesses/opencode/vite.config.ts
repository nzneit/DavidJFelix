import {cloudflare} from '@cloudflare/vite-plugin'
import {type Plugin, defineConfig} from 'vite'

// `@opencode/server` imports `NodeHttpServerRequest` from the
// `@effect/platform-node` barrel (`browser-tunnel.ts` and `machine.ts`).
// That barrel loads Node modules that call `createRequire(import.meta.url)`.
// Delete this plugin when upstream switches to a deep import.
function effectPlatformNodeShim(): Plugin {
  const byTarget = new Map<string, string>()
  const byId = new Map<string, string>()

  return {
    name: 'effect-platform-node-shim',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (source !== '@effect/platform-node') {
        return null
      }
      const resolved = await this.resolve('@effect/platform-node/NodeHttpServerRequest', importer, {
        skipSelf: true,
      })
      if (resolved === null || Boolean(resolved.external)) {
        this.error(
          `Cannot resolve @effect/platform-node/NodeHttpServerRequest from ${importer ?? '<unknown>'}; refusing to fall through to the Node barrel.`,
        )
      }
      const existing = byTarget.get(resolved.id)
      if (existing === undefined) {
        const id = `\0effect-platform-node-shim/${byTarget.size}`
        byTarget.set(resolved.id, id)
        byId.set(id, resolved.id)
        return id
      }
      return existing
    },
    load(id) {
      const target = byId.get(id)
      if (target === undefined) {
        return null
      }
      return `export * as NodeHttpServerRequest from ${JSON.stringify(target)}\n`
    },
  }
}

export default defineConfig({
  // Each local run starts with an empty Durable Object database.
  plugins: [effectPlatformNodeShim(), cloudflare({persistState: false})],
})
