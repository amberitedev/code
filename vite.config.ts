import { defaultServerConditions, defineConfig } from 'vite-plus'
import { configDefaults } from 'vite-plus/test/config'

import { svgViews } from './packages/ui/src/icons/vite.ts'

// T3 Code's lint rules (scripts/oxlint-plugin-t3code). The test rules check the file name themselves.
const T3CODE_RULES = [
	'namespace-effect-imports',
	'namespace-node-imports',
	'no-dom-test-environment',
	'no-em-dash-copy',
	'no-inline-schema-compile',
	'no-low-value-comments',
	'no-manual-effect-runtime-in-tests',
	'no-polling-loop-in-tests',
	'no-real-time-wait-in-tests',
	'no-test-in-loop',
	'no-test-timeout-or-unreasoned-skip',
	'no-unscoped-has',
	'no-wall-clock-in-tests',
	'prefer-catch-tags',
	'prefer-effect-fn',
	'require-suppression-reason',
]

export default defineConfig({
	check: {
		fmt: false,
	},
	test: {
		// `--changed` follows imports. These reach tests without one, so a change to them runs every test:
		// installed packages, the manifests `cargo metadata` reads, rsfx (a submodule, which Git lists as its
		// folder) and the icon plugin above.
		forceRerunTriggers: [
			...configDefaults.forceRerunTriggers,
			'**/pnpm-lock.yaml',
			'**/Cargo.toml',
			'**/packages/effect-rs',
			'**/packages/ui/src/icons/vite.ts',
		],
		projects: [
			{
				// `*.svg?view` icons, for tests of the new App's components.
				plugins: [svgViews()],
				// rsfx's packages run from their source, which needs no build.
				ssr: {
					noExternal: [/^@rsfx\//],
					resolve: { conditions: ['rsfx-source', ...defaultServerConditions] },
				},
				test: {
					name: 'unit',
					environment: 'node',
					include: [
						'scripts/**/*.test.ts',
						'apps/app/src/**/*.test.ts',
						'packages/contracts/src/**/*.test.ts',
						'packages/client-runtime/src/**/*.test.ts',
						'packages/ui/src/**/*.test.ts',
						'packages/fixtures/src/**/*.test.ts',
						'packages/modrinth-ui-dev/src/**/*.test.ts',
						'packages/shared/src/**/*.test.ts',
					],
					exclude: [
						'**/*.live.test.ts',
						'**/.data/**',
						'**/.repos/**',
						'**/dist/**',
						'**/node_modules/**',
						'**/target/**',
					],
					hookTimeout: 60_000,
					testTimeout: 60_000,
					// Files share a worker's modules, so a test that replaces a global puts it back. Loading
					// Effect again for every file was most of a run.
					isolate: false,
				},
			},
			{
				// Checks against live services, such as our Modrinth contract against Modrinth's spec.
				test: {
					name: 'live',
					environment: 'node',
					include: ['packages/*/src/**/*.live.test.ts', 'apps/backend/src/**/*.live.test.ts'],
					exclude: [...configDefaults.exclude, 'packages/modrinth-ui-dev/**'],
					testTimeout: 60_000,
					// CI requires these, and a service can miss one request.
					retry: 2,
				},
			},
			{
				// The App on Modrinth's main, in a browser.
				test: {
					name: 'modrinth-ui',
					environment: 'node',
					include: ['packages/modrinth-ui-dev/src/**/*.live.test.ts'],
					// Modrinth's source is downloaded and installed the first time.
					hookTimeout: 600_000,
					testTimeout: 120_000,
				},
			},
		],
	},
	staged: {
		// One glob, so its commands run in order and lint reads the formatted files. knip stays in
		// check:changed and CI: it reads the whole working tree, not what is staged.
		'*': [
			'vp fmt --no-error-on-unmatched-pattern',
			'vp lint --deny-warnings --no-error-on-unmatched-pattern',
		],
	},
	fmt: {
		semi: false,
		singleQuote: true,
		useTabs: true,
		ignorePatterns: [
			'.data/**',
			'.repos/**',
			// rsfx, a submodule with its own rules.
			'packages/effect-rs/**',
			'.turbo/**',
			'**/.nuxt/**',
			'**/.output/**',
			'**/dist/**',
			'**/node_modules/**',
			'**/target/**',
			// Locale JSON stays in upstream's two-space format so translation syncs merge cleanly.
			'**/src/locales/**',
			'pnpm-lock.yaml',
			'*.tsbuildinfo',
			// tombi owns TOML formatting; formatting it here too makes CI's tombi check fail.
			'**/*.toml',
			// Server profiles written by apps/server-meta.
			'meta/**',
		],
		sortPackageJson: {},
	},
	lint: {
		ignorePatterns: [
			// Generated files.
			'**/generated/**',
			'.data/**',
			'.repos/**',
			// rsfx, a submodule with its own rules.
			'packages/effect-rs/**',
			'.turbo/**',
			'**/.nuxt/**',
			'**/.output/**',
			'**/dist/**',
			'**/node_modules/**',
			'**/target/**',
		],
		plugins: ['eslint', 'import', 'oxc', 'typescript', 'unicorn'],
		jsPlugins: ['./scripts/oxlint-plugin-t3code/index.ts'],
		categories: {
			correctness: 'warn',
			perf: 'warn',
			suspicious: 'warn',
		},
		rules: {
			'eslint/no-await-in-loop': 'off',
			'eslint/no-control-regex': 'off',
			'eslint/no-shadow': 'off',
			'eslint/no-underscore-dangle': 'off',
			'eslint/no-unmodified-loop-condition': 'off',
			'eslint/no-unsafe-finally': 'off',
			'eslint/no-useless-constructor': 'off',
			'eslint/preserve-caught-error': 'off',
			'import/no-named-as-default': 'off',
			'import/no-named-as-default-member': 'off',
			'import/no-unassigned-import': 'off',
			'oxc/no-accumulating-spread': 'off',
			'oxc/no-map-spread': 'off',
			'typescript/consistent-return': 'off',
			'typescript/no-base-to-string': 'off',
			'typescript/no-duplicate-type-constituents': 'off',
			'typescript/no-floating-promises': 'off',
			'typescript/no-implied-eval': 'off',
			'typescript/no-meaningless-void-operator': 'off',
			'typescript/no-redundant-type-constituents': 'off',
			'typescript/no-unnecessary-boolean-literal-compare': 'off',
			'typescript/no-unnecessary-type-arguments': 'off',
			'typescript/no-unnecessary-type-assertion': 'off',
			'typescript/no-unnecessary-type-conversion': 'off',
			'typescript/no-unnecessary-type-parameters': 'off',
			'typescript/no-unsafe-type-assertion': 'off',
			'typescript/await-thenable': 'off',
			'typescript/require-array-sort-compare': 'off',
			'typescript/restrict-template-expressions': 'off',
			'typescript/unbound-method': 'off',
			'unicorn/consistent-function-scoping': 'off',
			'unicorn/no-array-reverse': 'off',
			'unicorn/no-array-sort': 'off',
			'unicorn/no-instanceof-builtins': 'off',
			'unicorn/no-invalid-fetch-options': 'off',
			'unicorn/no-new-array': 'off',
			'unicorn/no-useless-fallback-in-spread': 'off',
			'unicorn/no-useless-length-check': 'off',
			'unicorn/no-useless-spread': 'off',
			'unicorn/prefer-add-event-listener': 'off',
			'unicorn/prefer-set-has': 'off',
			...Object.fromEntries(T3CODE_RULES.map((rule) => [`t3code/${rule}`, 'error'] as const)),
		},
		options: {
			typeAware: false,
			typeCheck: false,
		},
		overrides: [
			{
				// Tests build their programs inline.
				files: ['**/*.{test,spec,e2e}.{ts,tsx,mts,mjs}', '**/tests/**'],
				rules: { 't3code/prefer-effect-fn': 'off' },
			},
			{
				// The rules' own tests hold the strings they reject.
				files: ['scripts/oxlint-plugin-t3code/**'],
				rules: {
					't3code/no-dom-test-environment': 'off',
					't3code/no-em-dash-copy': 'off',
				},
			},
			{
				files: ['packages/fixtures/scenarios/*.e2e.ts'],
				rules: {
					'eslint/no-restricted-properties': [
						'error',
						...['act', 'assert'].map((property) => ({
							object: 'agent',
							property,
							message: 'A scenario runs with no model; assert with expect on what the page shows.',
						})),
					],
				},
			},
		],
	},
})
