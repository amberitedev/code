import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { createApp } from 'vue'

const posthog = vi.hoisted(() => ({
	init: vi.fn(),
	capture: vi.fn(),
	debug: vi.fn(),
	opt_in_capturing: vi.fn(),
	opt_out_capturing: vi.fn(),
}))
vi.mock('posthog-js', () => ({ posthog }))

beforeEach(() => {
	vi.resetModules()
	vi.clearAllMocks()
	vi.stubGlobal('window', new EventTarget())
})

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

// The first input loads PostHog; this waits for its dynamic import to settle.
async function firstInput() {
	window.dispatchEvent(new Event('pointerdown'))
	await vi.dynamicImportSettled()
}

test('a dev build without VITE_TELEMETRY loads nothing and sends nothing', async () => {
	vi.stubEnv('VITE_TELEMETRY', '0')
	const analytics = await import('./analytics')
	const { setupErrorReporting } = await import('./error-reporting')
	const app = createApp({})
	const router = { onError: vi.fn() }

	analytics.initAnalytics()
	analytics.trackEvent('Launched', { version: '1.0.0', dev: true })
	setupErrorReporting(app, router, '1.0.0')
	await firstInput()

	expect(analytics.telemetryAllowed).toBe(false)
	expect(posthog.init).not.toHaveBeenCalled()
	expect(app.config.errorHandler).toBeUndefined()
	expect(router.onError).not.toHaveBeenCalled()
})

test('with telemetry off, events are dropped, including after turning it off at runtime', async () => {
	vi.stubEnv('VITE_TELEMETRY', '1')
	const analytics = await import('./analytics')

	analytics.trackEvent('Launched', { version: '1.0.0', dev: false })
	await firstInput()
	expect(posthog.init).not.toHaveBeenCalled()

	analytics.optInAnalytics()
	await firstInput()
	expect(posthog.init).toHaveBeenCalledOnce()
	analytics.trackEvent('PageView', { path: '/', fromPath: '', failed: false })
	expect(posthog.capture).toHaveBeenCalledTimes(1)

	analytics.optOutAnalytics()
	analytics.trackEvent('PageView', { path: '/', fromPath: '', failed: false })
	expect(posthog.opt_out_capturing).toHaveBeenCalled()
	expect(posthog.capture).toHaveBeenCalledTimes(1)
})

test('home folders are replaced with ~', async () => {
	const { scrubHomeFolders } = await import('./analytics')
	expect(scrubHomeFolders('C:\\Users\\Jane Doe\\AppData\\x.jar')).toBe('~\\AppData\\x.jar')
	expect(scrubHomeFolders('open c:/users/jane/a and /home/jane/b')).toBe('open ~/a and ~/b')
	expect(scrubHomeFolders('/Users/jane/Library/x')).toBe('~/Library/x')
	expect(scrubHomeFolders('cannot access C:\\Users\\jane')).toBe('cannot access ~')
	expect(scrubHomeFolders('/home/jane: Permission denied')).toBe('~: Permission denied')
	expect(scrubHomeFolders('{"message":"cannot access /home/jane"}')).toBe(
		'{"message":"cannot access ~"}',
	)
	expect(scrubHomeFolders('C:\\\\Users\\\\jane\\\\x')).toBe('~\\\\x')
	expect(scrubHomeFolders('D:\\games\\mods\\x.jar')).toBe('D:\\games\\mods\\x.jar')
})
