// effect-ui's browser tests, in a real Chromium: `*.browser.test.ts` files that need one, such as
// transition timing, and `*.twin.test.ts` files that render a port next to its Vue original
// (`src/testing/twin.ts`). See docs/internals/testing.md.
import * as NodeFs from 'node:fs'
import * as NodeModule from 'node:module'
import * as NodePath from 'node:path'

import vue from '@vitejs/plugin-vue'
import autoprefixer from 'autoprefixer'
import tailwindcss from 'tailwindcss'
import { playwright } from 'vite-plus/test/browser-playwright'
import { defineProject } from 'vite-plus/test/config'
import { registerTS } from 'vue/compiler-sfc'
import svgLoader from 'vite-svg-loader'

import { svgViews } from './src/icons/vite.ts'

const oldApp = NodePath.resolve(import.meta.dirname, '../../apps/app-frontend')

// Vue's SFC compiler resolves prop types with TypeScript 5's API, which this package's TypeScript 7
// lacks. Hand it the repo root's TypeScript 5, as the old App's build does.
registerTS(() =>
	NodeModule.createRequire(NodePath.resolve(import.meta.dirname, '../../package.json'))(
		'typescript',
	),
)

export default defineProject({
	plugins: [
		svgViews(),
		vue({
			// For the types `defineProps` imports. Vue's default reads them through TypeScript's
			// `ts.sys`, which this package's TypeScript 7 does not have.
			script: {
				fs: {
					fileExists: NodeFs.existsSync,
					readFile: (file) => NodeFs.readFileSync(file, 'utf8'),
					realpath: NodeFs.realpathSync,
				},
			},
			features: {
				// The scope id the old App's production build gave each SFC, which ports copy.
				componentIdGenerator: (path, source, _production, hash) =>
					hash(
						NodePath.relative(oldApp, NodePath.resolve(import.meta.dirname, path)).replaceAll(
							'\\',
							'/',
						) + source,
					),
			},
		}),
		// The old App's SVG loader and SVGO setup (apps/app-frontend/vite.config.ts).
		svgLoader({
			svgoConfig: {
				plugins: [
					{
						name: 'preset-default',
						params: { overrides: { removeViewBox: false, cleanupIds: { minify: false } } },
					},
				],
			},
		}),
	],
	css: {
		postcss: {
			plugins: [
				tailwindcss({
					config: NodePath.join(import.meta.dirname, 'src/testing/tailwind.config.ts'),
				}),
				autoprefixer(),
			],
		},
	},
	test: {
		name: 'effect-ui-browser',
		// The App's own ports have twins too, such as its crash screen.
		include: [
			'src/**/*.browser.test.ts',
			'src/**/*.twin.test.ts',
			'../../apps/app-ui/src/**/*.twin.test.ts',
		],
		browser: {
			enabled: true,
			headless: true,
			provider: playwright(),
			// The App's default window, so breakpoints match it.
			viewport: { width: 1280, height: 800 },
			instances: [{ browser: 'chromium' }],
			screenshotFailures: false,
		},
	},
})
