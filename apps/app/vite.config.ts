import { svgViews } from '@amberite/ui/icons/vite'
import { rsfxTauri } from '@rsfx/platform-tauri/vite'
import tailwindcss from '@tailwindcss/vite'
import { defaultClientConditions, defineConfig } from 'vite'

import { reloadTabsOnRestart } from './src/dev-tabs.ts'

export default defineConfig({
	plugins: [svgViews(), tailwindcss(), rsfxTauri(), reloadTabsOnRestart()],
	clearScreen: false,
	// The old App's, so `config.ts` reads the same variables.
	envPrefix: ['VITE_', 'TAURI_', 'MODRINTH_'],
	build: { target: 'es2023' },
	// rsfx's packages run from their source, which needs no build.
	resolve: { conditions: ['rsfx-source', ...defaultClientConditions] },
})
