import OldCrashScreen from '../../../../app-frontend/src/features/crash/crash-screen.vue'
import { twin } from '@amberite/effect-ui/testing/twin'
import { test, vi } from 'vite-plus/test'

import { CrashScreen } from './crash-screen.ts'

// The original imports `Button` from the `@modrinth/ui` barrel, and one of the barrel's SFCs makes
// Vue's type resolver reach for TypeScript 5 APIs this package's TypeScript 7 lacks.
vi.mock('../../../../../packages/ui/index.ts', async () => ({
	Button: (await import('../../../../../packages/ui/src/components/base/buttons/Button.vue'))
		.default,
}))

const props = {
	message: "Cannot read properties of undefined (reading 'name')",
	report: [
		'Amberite 0.1.0',
		'Route: /hosting/manage/',
		'Source: page',
		"TypeError: Cannot read properties of undefined (reading 'name')\n    at view (servers.ts:1:1)",
	].join('\n'),
}

// No steps: each side's screen covers the window, so a pointer on one lands on the other. Its
// buttons have twins of their own.
test('the crash screen matches the original', () =>
	twin({
		vue: { component: OldCrashScreen, props: { ...props, retry: () => {} } },
		effect: (h) => CrashScreen(h, { props }),
	}))
