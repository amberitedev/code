import type { App } from 'vue'
import type { Router } from 'vue-router'

import { scrubHomeFolders, telemetryAllowed } from '@/helpers/analytics'

let enabled = false

/** Follows the `telemetry` setting. Reports are dropped while it is off, even once Sentry loaded. */
export function setErrorReportingEnabled(value: boolean) {
	enabled = value
}

/**
 * Sends errors to Sentry, loading it on the first error or input so it stays off the startup
 * path. Call after `installCrashScreen`, whose handler this wraps. A failed navigation reaches
 * neither that handler nor the window, so it comes from `router`.
 */
export function setupErrorReporting(
	app: App,
	router: Pick<Router, 'onError'>,
	release: string,
): void {
	if (!telemetryAllowed) return

	const previousHandler = app.config.errorHandler
	let pending: Promise<typeof import('@sentry/vue')> | undefined
	let queuedErrors = 0

	function removeListeners() {
		window.removeEventListener('pointerdown', activate)
		window.removeEventListener('keydown', activate)
		window.removeEventListener('error', onError)
		window.removeEventListener('unhandledrejection', onRejection)
	}

	function load() {
		pending ??= import('@sentry/vue').then((sentry) => {
			app.config.errorHandler = previousHandler
			sentry.init({
				app,
				dsn: 'https://41be2737bd5d1543b964c7da351c2053@o4511631054733312.ingest.de.sentry.io/4512543945261136',
				release: `amberite@${release}`,
				environment: import.meta.env.PROD ? 'production' : 'development',
				dataCollection: { userInfo: false },
				// Props hold instance names, Core addresses and paths.
				attachProps: false,
				// Only errors, so `beforeSend` gates everything: no sessions, no drop counts.
				// And no breadcrumbs: they log every request and console line, with the addresses of
				// the user's Cores and the names of their instances.
				integrations: (defaults) =>
					defaults.filter(
						({ name }) => !['BrowserSession', 'Breadcrumbs', 'Console'].includes(name),
					),
				maxBreadcrumbs: 0,
				sendClientReports: false,
				beforeSend(event) {
					if (!enabled) return null
					// The address is the route, which can name an instance or a user.
					event.request = { headers: { 'User-Agent': navigator.userAgent } }
					// Every string in it: messages, and the paths in a stack trace.
					const scrubbed: typeof event = JSON.parse(scrubHomeFolders(JSON.stringify(event)))
					return scrubbed
				},
			})
			removeListeners()
			return sentry
		})
		return pending
	}

	function capture(error: unknown) {
		if (!enabled || queuedErrors >= 20) return
		queuedErrors++
		void load()
			.then((sentry) => sentry.captureException(error))
			.catch(() => {})
			.finally(() => {
				queuedErrors--
			})
	}

	function onError(event: ErrorEvent) {
		capture(event.error ?? event.message)
	}

	function onRejection(event: PromiseRejectionEvent) {
		capture(event.reason)
	}

	function activate() {
		if (enabled) void load().catch(() => {})
	}

	app.config.errorHandler = (error, instance, info) => {
		if (previousHandler) previousHandler(error, instance, info)
		else console.error(error)
		capture(error)
	}
	router.onError(capture)
	window.addEventListener('error', onError)
	window.addEventListener('unhandledrejection', onRejection)
	window.addEventListener('pointerdown', activate, { once: true, passive: true })
	window.addEventListener('keydown', activate, { once: true })
	app.onUnmount(removeListeners)
}
