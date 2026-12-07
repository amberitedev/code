import { Clock, Context, Effect, Layer } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

const APP_UPDATE_POPUP_DELAY_MS = 24 * 60 * 60 * 1000

const UPDATE_PROMPT_STORAGE_KEY = 'modrinth-app-update-prompt-state'

export interface AppUpdate {
	readonly rid: number
	readonly version: string
	readonly currentVersion?: string
}

export type AppUpdatePromptStage = 'available' | 'downloaded'

interface UpdatePromptState {
	version: string
	stage: AppUpdatePromptStage
	actionableSince: number
	lastUserActionAt?: number | undefined
	popupShownAt?: number | undefined
}

/** The old module's `appUpdateState` refs. The root writes them as it checks and downloads. */
export interface AppUpdateState {
	readonly progress: number
	readonly metered: boolean
	readonly finishedDownloading: boolean
	readonly downloading: boolean
	readonly restarting: boolean
	readonly availableUpdate: AppUpdate | null
	readonly updateSize: number | null
	readonly updatesEnabled: boolean
}

export const appUpdateAtom = Atom.make<AppUpdateState>({
	progress: 0,
	metered: true,
	finishedDownloading: false,
	downloading: false,
	restarting: false,
	availableUpdate: null,
	updateSize: null,
	updatesEnabled: true,
}).pipe(Atom.keepAlive)

export const AppUpdateKey = UiAtom.share(appUpdateAtom, { name: 'AppUpdate' })

/** The old `appUpdateState` computeds. */
export const appUpdateView = (state: AppUpdateState) => ({
	downloadPercent: Math.trunc(state.progress * 100),
	isVisible: !!state.availableUpdate && !state.restarting && state.updatesEnabled,
})

const readPromptState = (): UpdatePromptState | null => {
	try {
		const raw = localStorage.getItem(UPDATE_PROMPT_STORAGE_KEY)
		if (!raw) return null
		const parsed: unknown = JSON.parse(raw)
		if (
			typeof parsed !== 'object' ||
			parsed === null ||
			!('version' in parsed) ||
			typeof parsed.version !== 'string' ||
			!parsed.version ||
			!('actionableSince' in parsed) ||
			typeof parsed.actionableSince !== 'number'
		) {
			return null
		}
		const field = (key: string) => {
			const value: unknown = Reflect.get(parsed, key)
			return typeof value === 'number' ? value : undefined
		}
		const stage: unknown = Reflect.get(parsed, 'stage')
		return {
			version: parsed.version,
			stage: stage === 'downloaded' ? 'downloaded' : 'available',
			actionableSince: parsed.actionableSince,
			lastUserActionAt: field('lastUserActionAt'),
			popupShownAt: field('popupShownAt'),
		}
	} catch {
		return null
	}
}

const writePromptState = (state: UpdatePromptState) => {
	try {
		localStorage.setItem(UPDATE_PROMPT_STORAGE_KEY, JSON.stringify(state))
	} catch (error) {
		console.warn('Failed to persist update prompt state:', error)
	}
}

/** Starts the popup's delay for a version and stage, unless it already started. */
export const markAppUpdateActionable = (
	version: string,
	stage: AppUpdatePromptStage,
	now: number,
) => {
	const existing = readPromptState()
	if (existing?.version === version && existing.stage === stage) return
	writePromptState({ version, stage, actionableSince: now })
}

export const markAppUpdatePopupShown = (
	version: string,
	stage: AppUpdatePromptStage,
	now: number,
) => {
	const existing = readPromptState()
	const isSamePrompt = existing?.version === version && existing.stage === stage
	writePromptState({
		version,
		stage,
		actionableSince: isSamePrompt ? existing.actionableSince : now,
		lastUserActionAt: isSamePrompt ? existing.lastUserActionAt : undefined,
		popupShownAt: now,
	})
}

/** When the popup may show for this prompt, or `null` once it has shown or never started. */
export const getNextAppUpdatePopupTime = (version: string, stage: AppUpdatePromptStage) => {
	const existing = readPromptState()
	if (existing?.version !== version || existing.stage !== stage || existing.popupShownAt) {
		return null
	}
	return (
		Math.max(existing.actionableSince, existing.lastUserActionAt ?? 0) + APP_UPDATE_POPUP_DELAY_MS
	)
}

/** A user acted on the prompt: its popup waits a full delay from now. */
const recordAppUpdateUserAction = (
	registry: AtomRegistry.AtomRegistry,
	stage?: AppUpdatePromptStage,
) =>
	Effect.gen(function* () {
		const state = registry.get(appUpdateAtom)
		const version = state.availableUpdate?.version
		if (!version) return
		const promptStage = stage ?? (state.finishedDownloading ? 'downloaded' : 'available')
		const now = yield* Clock.currentTimeMillis
		const existing = readPromptState()
		const isSamePrompt = existing?.version === version && existing.stage === promptStage
		writePromptState({
			version,
			stage: promptStage,
			actionableSince: isSamePrompt ? existing.actionableSince : now,
			lastUserActionAt: now,
			popupShownAt: isSamePrompt ? existing.popupShownAt : undefined,
		})
	})

/** What the update prompt's buttons do: `setAppUpdateActions`. The root provides it. */
export class AppUpdateActions extends Context.Service<
	AppUpdateActions,
	{
		readonly download: Effect.Effect<void>
		readonly install: Effect.Effect<void>
		readonly changelog: Effect.Effect<void>
	}
>()('app/AppUpdateActions') {
	/** Until the root provides its actions, the buttons do nothing, as before. */
	static readonly none = Layer.succeed(AppUpdateActions, {
		download: Effect.void,
		install: Effect.void,
		changelog: Effect.void,
	})
}

export class DownloadAvailableAppUpdate extends Command.Service<DownloadAvailableAppUpdate>()(
	'app/DownloadAvailableAppUpdate',
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const actions = yield* AppUpdateActions
			const registry = yield* AtomRegistry.AtomRegistry
			return () =>
				Effect.andThen(recordAppUpdateUserAction(registry, 'available'), actions.download)
		}),
	)
}

export class InstallAvailableAppUpdate extends Command.Service<InstallAvailableAppUpdate>()(
	'app/InstallAvailableAppUpdate',
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const actions = yield* AppUpdateActions
			const registry = yield* AtomRegistry.AtomRegistry
			return () =>
				Effect.andThen(recordAppUpdateUserAction(registry, 'downloaded'), actions.install)
		}),
	)
}

export class OpenAppUpdateChangelog extends Command.Service<OpenAppUpdateChangelog>()(
	'app/OpenAppUpdateChangelog',
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const actions = yield* AppUpdateActions
			const registry = yield* AtomRegistry.AtomRegistry
			return () => Effect.andThen(recordAppUpdateUserAction(registry), actions.changelog)
		}),
	)
}

// PORT: ROOT (App.vue) writes `appUpdateAtom` and provides `AppUpdateActions` in place of
// `AppUpdateActions.none`.
export const AppUpdateLayers = Layer.mergeAll(
	DownloadAvailableAppUpdate.layer,
	InstallAvailableAppUpdate.layer,
	OpenAppUpdateChangelog.layer,
)
