import { fileURLToPath } from 'node:url'

import { svgViews } from '@amberite/effect-ui/icons/vite'
import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'
import { defineConfig } from 'vite'

export default defineConfig({
	plugins: [svgViews()],
	css: {
		postcss: {
			plugins: [
				// By path: Tailwind otherwise looks for its config where the command runs.
				tailwindcss({ config: fileURLToPath(new URL('tailwind.config.ts', import.meta.url)) }),
				autoprefixer(),
			],
		},
	},
	clearScreen: false,
	// The old App's, so `config.ts` reads the same variables.
	envPrefix: ['VITE_', 'TAURI_', 'MODRINTH_'],
	build: {
		target: 'es2023',
		// The old App's CSS targets, which decide the prefixes its build added.
		cssTarget: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
	},
})
