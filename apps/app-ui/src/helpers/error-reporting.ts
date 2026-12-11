import { scrubHomeFolders, telemetryAllowed } from './analytics.ts'

let enabled = false
let capture: (error: unknown) => void = () => {}

/** Follows the `telemetry` setting. Reports are dropped while it is off, even once Sentry loaded. */
export function setErrorReportingEnabled(value: boolean) {
	enabled = value
}

/**
 * Sends an error to Sentry. The root calls it for what the old App's Vue error handler and
 * `router.onError` saw: a component or Command that died. The window's own errors come on their own.
 */
export function reportError(error: unknown) {
	capture(error)
}

/**
 * Sends errors to Sentry, loading it on the first error or input so it stays off the startup
 * path. Returns the function that stops listening.
 */
export function setupErrorReporting(release: string): () => void {
	if (!telemetryAllowed) return () => {}

	let pending: Promise<typeof import('@sentry/browser')> | undefined
	let queuedErrors = 0

	function removeListeners() {
		window.removeEventListener('pointerdown', activate)
		window.removeEventListener('keydown', activate)
		window.removeEventListener('error', onError)
		window.removeEventListener('unhandledrejection', onRejection)
	}

	function load() {
		pending ??= import('@sentry/browser').then((sentry) => {
			sentry.init({
				dsn: 'https://41be2737bd5d1543b964c7da351c2053@o4511631054733312.ingest.de.sentry.io/4512543945261136',
				release: `amberite@${release}`,
				environment: import.meta.env.PROD ? 'production' : 'development',
				dataCollection: { userInfo: false },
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

	capture = (error) => {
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

	window.addEventListener('error', onError)
	window.addEventListener('unhandledrejection', onRejection)
	window.addEventListener('pointerdown', activate, { once: true, passive: true })
	window.addEventListener('keydown', activate, { once: true })
	return removeListeners
}
