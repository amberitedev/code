import OldCrashScreen from '../../../../app-frontend/src/features/crash/crash-screen.vue'
import { twin } from '@amberite/effect-ui/testing/twin'
import { test } from 'vite-plus/test'

import { CrashScreen } from './crash-screen.ts'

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
