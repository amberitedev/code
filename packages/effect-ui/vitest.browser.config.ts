// effect-ui's browser tests: `*.browser.test.ts` files that need a real Chromium, such as
// transition timing. See docs/internals/testing.md.
import { playwright } from 'vite-plus/test/browser-playwright'
import { defineProject } from 'vite-plus/test/config'

export default defineProject({
	test: {
		name: 'effect-ui-browser',
		include: ['src/**/*.browser.test.ts'],
		browser: {
			enabled: true,
			headless: true,
			provider: playwright(),
			instances: [{ browser: 'chromium' }],
			screenshotFailures: false,
		},
	},
})
