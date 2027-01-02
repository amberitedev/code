import { svgViews } from '@amberite/ui/icons/vite'
import { DevToolsVite } from '@effect/ui-devtools/node'
import { rsfxTauri } from '@rsfx/platform-tauri/vite'
import tailwindcss from '@tailwindcss/vite'
import { defaultClientConditions, defineConfig } from 'vite'

import { reloadTabsOnRestart } from './src/dev-tabs.ts'

// `panel` is missing from the plugin's types. Without it the page still reports to the devtools, and
// draws no button over the App.
const overlay = { webMcp: false, panel: false }

export default defineConfig({
	plugins: [
		svgViews(),
		tailwindcss(),
		rsfxTauri(),
		reloadTabsOnRestart(),
		DevToolsVite.plugin({
			port: Number(process.env.DEVTOOLS_PORT) || undefined,
			// Loading the App already writes about 1,000 entries, the default.
			size: 5_000,
			overlay,
		}),
	],
	clearScreen: false,
	// The old App's, so `config.ts` reads the same variables.
	envPrefix: ['VITE_', 'TAURI_', 'MODRINTH_'],
	build: { target: 'es2023' },
	// rsfx's packages run from their source, which needs no build.
	resolve: { conditions: ['rsfx-source', ...defaultClientConditions] },
})
