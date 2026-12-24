import * as NodeURL from 'node:url'

import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import { plugin as effectUi } from 'effect/ui/html/HtmlServerVite'
import { defineConfig, type Plugin } from 'vite'

import { githubReleases, sampleReleases } from './src/lib/github.ts'

/** `curl -fsSL <site>/install | sh`: the Core's install script, published as a file. */
const installScript = (): Plugin => ({
	name: 'amberite:install-script',
	async generateBundle() {
		const script = new URL('../core/scripts/install.sh', import.meta.url)
		this.emitFile({
			type: 'asset',
			fileName: 'install',
			source: await this.fs.readFile(NodeURL.fileURLToPath(script)),
		})
	},
})

export default defineConfig(async ({ mode }) => {
	// Only a production build reads GitHub, so the pages can be worked on before anything is released.
	const releases =
		mode === 'production'
			? await Effect.runPromise(githubReleases.pipe(Effect.provide(FetchHttpClient.layer)))
			: sampleReleases
	return {
		plugins: [effectUi({ entry: '/src/entry.server.ts' }), installScript()],
		define: { __RELEASES__: JSON.stringify(releases) },
		server: { port: 4321 },
	}
})
