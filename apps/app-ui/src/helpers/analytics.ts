import { wire } from '@amberite/client-runtime/wire'
import { Effect } from 'effect'
import { Command } from 'effect/ui'
import type { PostHog } from 'posthog-js'

interface InstanceProperties {
	loader: string
	game_version: string
}

interface ProjectProperties extends InstanceProperties {
	id: string
	project_type: string
}

type AnalyticsEventMap = {
	Launched: { version: string; dev: boolean }
	PageView: { path: string; fromPath: string; failed: boolean }
	InstanceCreate: { source: string }
	InstanceCreateStart: { source: string }
	InstanceStart: InstanceProperties & { source: string }
	InstanceStop: Partial<InstanceProperties> & { source?: string }
	InstanceDuplicate: InstanceProperties
	InstanceRepair: InstanceProperties
	InstanceRemove: InstanceProperties
	InstanceSetIcon: Record<string, never>
	InstanceRemoveIcon: Record<string, never>
	InstanceCreateIcon: Record<string, never>
	InstanceEditCreatedIcon: Record<string, never>
	InstanceSaveCreatedIcon: Record<string, never>
	InstanceProjectUpdate: InstanceProperties & { id: string; name: string; project_type: string }
	InstanceProjectDisable: InstanceProperties & {
		id: string
		name: string
		project_type: string
		disabled: boolean
	}
	InstanceProjectRemove: InstanceProperties & { id: string; name: string; project_type: string }
	ProjectInstall: ProjectProperties & { version_id: string; title: string; source: string }
	ProjectInstallStart: { source: string }
	PackInstall: { id: string; version_id: string; title: string; source: string }
	PackInstallStart: Record<string, never>
	AccountLogIn: { source?: string }
	AccountLogOut: Record<string, never>
	JavaTest: { path: string; success: boolean }
	JavaManualSelect: { version: string }
	JavaAutoDetect: { path: string; version: string }
}

export type AnalyticsEvent = keyof AnalyticsEventMap

/** Dev builds send nothing, so dev stacks stay out of the data. `VITE_TELEMETRY=1` opts one in. */
export const telemetryAllowed = import.meta.env.PROD || import.meta.env.VITE_TELEMETRY === '1'

const homeFolder = /(?:[a-z]:[\\/]+users|\/users|\/home)[\\/]+[^\\/:*?"<>|\r\n]+/gi

/** Replaces the user's home folder in a path with `~`, so nothing sent carries their name. */
export function scrubHomeFolders(text: string): string {
	return text.replace(homeFolder, '~')
}

let analytics: PostHog | undefined
let pending: Promise<void> | undefined
let enabled = false
let activated = false
let debug = false
const events: Array<{
	name: AnalyticsEvent
	properties?: AnalyticsEventMap[AnalyticsEvent] | undefined
	timestamp: Date
}> = []

function removeActivationListeners() {
	window.removeEventListener('pointerdown', activate)
	window.removeEventListener('keydown', activate)
}

// PostHog loads on the first input, so it stays off the startup path.
function activate() {
	activated = true
	removeActivationListeners()
	if (!enabled || pending || analytics) return
	pending = import('posthog-js')
		.then(({ posthog }) => {
			if (!enabled) return
			// Anonymous: never `identify`. Only events we `trackEvent` are sent.
			posthog.init('phc_mEAAgB5cfyJ557Jtp7vgZu2gb7GZjWgatwmDMouZmywo', {
				api_host: 'https://eu.i.posthog.com',
				persistence: 'localStorage',
				person_profiles: 'identified_only',
				autocapture: false,
				rageclick: false,
				capture_pageview: false,
				capture_pageleave: false,
				capture_dead_clicks: false,
				capture_heatmaps: false,
				capture_exceptions: false,
				capture_performance: false,
				disable_session_recording: true,
				disable_surveys: true,
				disable_product_tours: true,
				disable_conversations: true,
				disable_web_experiments: true,
				advanced_disable_flags: true,
				disable_external_dependency_loading: true,
				// The address is the route, which can name an instance. `PageView` sends its pattern.
				property_denylist: [
					'$current_url',
					'$pathname',
					'$referrer',
					'$initial_current_url',
					'$initial_pathname',
					'$initial_referrer',
					'$session_entry_url',
					'$session_entry_pathname',
					'$session_entry_referrer',
				],
				before_send(event) {
					if (!event) return event
					const properties: typeof event.properties = JSON.parse(
						scrubHomeFolders(JSON.stringify(event.properties)),
					)
					return { ...event, properties }
				},
			})
			analytics = posthog
			// The setting is the source of truth, so clear an opt-out PostHog remembers from before.
			posthog.opt_in_capturing({ captureEventName: false })
			if (debug) posthog.debug()
			for (const { name, properties, timestamp } of events.splice(0)) {
				posthog.capture(name, properties, { timestamp })
			}
		})
		.catch(() => {
			events.length = 0
		})
		.finally(() => {
			pending = undefined
		})
}

export const initAnalytics = () => {
	if (!telemetryAllowed || enabled) return
	enabled = true
	if (activated) activate()
	else {
		window.addEventListener('pointerdown', activate, { once: true, passive: true })
		window.addEventListener('keydown', activate, { once: true })
	}
}

export const debugAnalytics = () => {
	debug = true
	analytics?.debug()
}

export const optOutAnalytics = () => {
	enabled = false
	events.length = 0
	removeActivationListeners()
	analytics?.opt_out_capturing()
}

export const optInAnalytics = () => {
	initAnalytics()
	analytics?.opt_in_capturing({ captureEventName: false })
}

type OptionalArgs<T> = Record<string, never> extends T ? [properties?: T] : [properties: T]

const capture = (name: AnalyticsEvent, properties?: AnalyticsEventMap[AnalyticsEvent]) => {
	if (!enabled) return
	if (analytics) analytics.capture(name, properties)
	else {
		if (events.length >= 100) events.shift()
		events.push({ name, properties, timestamp: new Date() })
	}
}

export const trackEvent = <E extends AnalyticsEvent>(
	eventName: E,
	...args: OptionalArgs<AnalyticsEventMap[E]>
) => capture(eventName, args[0])

/** An event and its properties, as `TrackEvent` carries them. */
type TrackedEvent = {
	[E in AnalyticsEvent]: { name: E; properties?: AnalyticsEventMap[E] | undefined }
}[AnalyticsEvent]

/** `trackEvent` from an `update`, where the old App called it inline: `$.run(track(...))`. */
export class TrackEvent extends Command.Service<TrackEvent>()('analytics/TrackEvent', {
	args: { event: wire<TrackedEvent>() },
}) {
	static readonly layer = this.toLayer(({ event }) =>
		Effect.sync(() => capture(event.name, event.properties)),
	)
}

export const track = <E extends AnalyticsEvent>(
	name: E,
	...[properties]: OptionalArgs<AnalyticsEventMap[E]>
) => TrackEvent.make({ event: { name, properties } as TrackedEvent })
