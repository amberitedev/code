import { Desktop } from '@amberite/client-runtime/desktop'
import {
	GetAppInfo,
	WatchAccounts,
	WatchAppUpdate,
	WatchClientSettings,
	WatchOnboarding,
	WatchSharedSettings,
} from '@amberite/client-runtime/queries/desktop'
import type { AppInfo } from '@amberite/contracts/host'
import { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ProgressBar } from '@amberite/ui/components/base/ProgressBar'
import { TabbedModal, type TabbedModalTab } from '@amberite/ui/components/modal/TabbedModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, commonSettingsMessages } from '@amberite/ui/utils/common-messages'
import ArchiveIcon from '@modrinth/assets/icons/archive.svg?view'
import CircleUserIcon from '@modrinth/assets/icons/circle-user.svg?view'
import DatabaseIcon from '@modrinth/assets/icons/database.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import MessagesSquareIcon from '@modrinth/assets/icons/messages-square.svg?view'
import PaintbrushIcon from '@modrinth/assets/icons/paintbrush.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import Settings2Icon from '@modrinth/assets/icons/settings-2.svg?view'
import ShareIcon from '@modrinth/assets/icons/share.svg?view'
import ShieldIcon from '@modrinth/assets/icons/shield.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import ToggleRightIcon from '@modrinth/assets/icons/toggle-right.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChecklistDismissed, SetChecklistDismissed } from '../account/components/Onboarding.ts'
import { causeMessage } from '../causeMessage.ts'
import { HiddenInstancesSettings } from '../playing/components/HiddenInstances.ts'
import { SandboxSettingsForm } from '../playing/components/SandboxSettingsForm.ts'
import { CoresSettings } from '../servers/components/CoresSettings.ts'
import { PickedTheme, Theme } from '../shell/theme.ts'
import {
	DebugExports,
	isExporting,
	RequestedDebugExport,
} from '../troubleshooting/debug-exports.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'
import { AppearanceTab, BehaviorTab, type DisplayContext, FeatureFlagsTab } from './display-tabs.ts'
import { AccountRequired } from './AccountRequired.ts'
import { AccountTab } from './AccountTab.ts'
import { SettingsMessage, SettingsTab } from './message.ts'
import { ProfileTab } from './ProfileTab.ts'
import { RevealSetting } from './reveal-setting.ts'
import { ADVANCED_ROWS, searchEntries } from './search-entries.ts'
import { SharingTab } from './SharingTab.ts'
import { SocialTab } from './SocialTab.ts'
import {
	AppPrivacy,
	LaunchTab,
	parseArgs,
	parseEnvVars,
	StorageTab,
	type SystemContext,
	TroubleshootingTab,
} from './system-tabs.ts'

export { SettingsTab } from './message.ts'

const messages = defineMessages({
	general: { id: 'app.settings.sidebar.label.general', defaultMessage: 'General' },
	account: { id: 'settings.sidebar.label.account', defaultMessage: 'Account' },
	instanceDefaults: {
		id: 'app.settings.sidebar.label.instance-defaults',
		defaultMessage: 'Instance defaults',
	},
	system: { id: 'app.settings.sidebar.label.system', defaultMessage: 'System' },
	appearance: { id: 'app.settings.tabs.appearance', defaultMessage: 'Appearance' },
	behavior: { id: 'app.settings.tabs.behavior', defaultMessage: 'Behavior' },
	archived: { id: 'app.settings.tabs.archived', defaultMessage: 'Archived' },
	privacy: { id: 'app.settings.tabs.privacy', defaultMessage: 'Privacy' },
	cores: { id: 'app.settings.tabs.cores', defaultMessage: 'Cores' },
	sharing: { id: 'app.settings.tabs.sharing', defaultMessage: 'Sharing' },
	sandbox: { id: 'app.settings.tabs.sandbox', defaultMessage: 'Sandboxing' },
	launch: { id: 'app.settings.tabs.launch', defaultMessage: 'Launch' },
	storage: { id: 'app.settings.tabs.storage', defaultMessage: 'Storage' },
	search: { id: 'app.settings.search.placeholder', defaultMessage: 'Search settings...' },
	noResults: {
		id: 'app.settings.search.no-results',
		defaultMessage: 'No settings match your search.',
	},
	socialSignIn: {
		id: 'settings.social.signed-out',
		defaultMessage:
			'You can control who can interact with you, and manage blocked users with an Amberite account',
	},
	accountTab: { id: 'app.settings.tabs.account', defaultMessage: 'Account' },
	accountSignIn: {
		id: 'settings.account.signed-out',
		defaultMessage: 'Sign in with your Minecraft account to share instances and add friends.',
	},
	coresSignIn: {
		id: 'app.settings.cores.sign-in-required.description',
		defaultMessage: 'Sign in to add a Core',
	},
	sharingSignIn: {
		id: 'app.settings.sharing.sign-in-required.description',
		defaultMessage: 'Sign in to share instances',
	},
	downloading: { id: 'app.settings.downloading', defaultMessage: 'Downloading v{version}' },
	macos: { id: 'app.settings.operating-system.macos', defaultMessage: 'macOS' },
	developerModeButton: {
		id: 'app.settings.developer-mode-button.label',
		defaultMessage: 'Toggle developer mode',
	},
	developerModeEnabled: {
		id: 'app.settings.developer-mode-enabled',
		defaultMessage: 'Developer mode enabled.',
	},
})

const failed = (error: { readonly message: string }) =>
	Effect.succeed(SettingsMessage.Failed({ detail: error.message }))

export class SaveClientSettings extends Command.Service<SaveClientSettings>()(
	'settings/SaveClientSettings',
	{ args: { settings: ClientSettings }, success: SettingsMessage, mode: 'switch' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ settings }) =>
					desktop
						.SetClientSettings({ settings })
						.pipe(Effect.as(SettingsMessage.Done()), Effect.catch(failed)),
		),
	)
}

class SaveSharedSettings extends Command.Service<SaveSharedSettings>()(
	'settings/SaveSharedSettings',
	{ args: { settings: SharedSettings }, success: SettingsMessage, mode: 'switch' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ settings }) =>
					desktop
						.SetSharedSettings({ settings })
						.pipe(Effect.as(SettingsMessage.Done()), Effect.catch(failed)),
		),
	)
}

class OpenAppFolder extends Command.Service<OpenAppFolder>()('settings/OpenAppFolder', {
	args: { folder: Schema.Literals(['data', 'logs', 'databaseBackups', 'syncedOptions']) },
	success: SettingsMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ folder }) =>
					desktop
						.OpenAppFolder({ folder })
						.pipe(Effect.as(SettingsMessage.Done()), Effect.catch(failed)),
		),
	)
}

/** Reads the settings again after they failed to load. */
export class RetrySettings extends Command.Service<RetrySettings>()('settings/RetrySettings', {
	invalidates: () => [WatchClientSettings.entry({}), WatchSharedSettings.entry({})],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

const isSettingsTab = Schema.is(SettingsTab)

const Model = Schema.Struct({
	logoClicks: Schema.Number,
	drafts: Schema.Struct({
		jvmArgs: Schema.optional(Schema.String),
		envVars: Schema.optional(Schema.String),
	}),
	sliding: Schema.Struct({
		quickInstanceCount: Schema.optional(Schema.Number),
		memory: Schema.optional(Schema.Number),
		maxConcurrentDownloads: Schema.optional(Schema.Number),
		maxConcurrentWrites: Schema.optional(Schema.Number),
	}),
	flagQuery: Schema.String,
	languageQuery: Schema.String,
	advancedOpen: Schema.Boolean,
	/** The setting the search picked last, with a number that tells two picks of it apart. */
	found: Schema.NullOr(Schema.Struct({ id: Schema.String, pick: Schema.Number })),
})

const SettingsModalEvents = UiSchema.TaggedEnum({
	Hide: {},
	Selected: { tab: SettingsTab },
})

interface TabDefinition {
	readonly value: SettingsTab
	readonly icon: TabbedModalTab['icon']
	readonly label: { readonly id: string; readonly defaultMessage: string }
	readonly category: 'general' | 'account' | 'instanceDefaults' | 'system'
	readonly beta?: boolean
}

const TABS: ReadonlyArray<TabDefinition> = [
	{ value: 'appearance', icon: PaintbrushIcon, label: messages.appearance, category: 'general' },
	{ value: 'behavior', icon: Settings2Icon, label: messages.behavior, category: 'general' },
	{ value: 'archived', icon: ArchiveIcon, label: messages.archived, category: 'general' },
	{
		value: 'featureFlags',
		icon: ToggleRightIcon,
		label: commonSettingsMessages.featureFlags,
		category: 'general',
	},
	{ value: 'account', icon: CircleUserIcon, label: messages.accountTab, category: 'account' },
	{ value: 'privacy', icon: EyeOffIcon, label: messages.privacy, category: 'account' },
	{ value: 'cores', icon: ServerStackIcon, label: messages.cores, category: 'account' },
	{ value: 'sharing', icon: ShareIcon, label: messages.sharing, category: 'account' },
	{ value: 'launch', icon: PlayIcon, label: messages.launch, category: 'instanceDefaults' },
	{
		value: 'sandbox',
		icon: ShieldIcon,
		label: messages.sandbox,
		category: 'instanceDefaults',
		beta: true,
	},
	{ value: 'storage', icon: DatabaseIcon, label: messages.storage, category: 'system' },
	{
		value: 'troubleshooting',
		icon: WrenchIcon,
		label: troubleshootingMessages.tabTitle,
		category: 'system',
	},
]

const platformName = (intl: VIntl, info: AppInfo) =>
	info.platform === 'macos'
		? intl.formatMessage(messages.macos)
		: `${info.platform.charAt(0).toUpperCase()}${info.platform.slice(1)}`

/**
 * The App's settings, a tab per area. The parent owns whether it is open and which tab shows.
 * Every change saves at once; the watched settings bring it back.
 */
export const SettingsModalNoDeps = Html.component({
	name: 'SettingsModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		tab: SettingsTab,
		/** Opened onto the tab, which a phone shows as its page instead of the list of tabs. */
		page: Schema.optional(Schema.Boolean),
	}),
	model: Model,
	message: SettingsMessage,
	events: SettingsModalEvents,
	reads: { intl: I18n, theme: Theme, exports: DebugExports },
	queries: {
		client: { query: WatchClientSettings, args: () => ({}) },
		shared: { query: WatchSharedSettings, args: () => ({}) },
		accounts: { query: WatchAccounts, args: () => ({}) },
		update: { query: WatchAppUpdate, args: () => ({}) },
		info: { query: GetAppInfo, args: () => ({}) },
		checklistDismissed: { query: ChecklistDismissed, args: () => ({}) },
		onboarding: { query: WatchOnboarding, args: () => ({}) },
	},
}).make({
	init: () => ({
		logoClicks: 0,
		drafts: {},
		sliding: {},
		flagQuery: '',
		languageQuery: '',
		advancedOpen: false,
		found: null,
	}),
	update: {
		Hid: ($) => $.emit(SettingsModalEvents.Hide()),
		AfterHid: ($) => $.evolve({ found: null }),
		PickedTab: ($, { tab, found }) =>
			isSettingsTab(tab)
				? $.evolve({
						found: found === undefined ? null : { id: found, pick: ($.model.found?.pick ?? 0) + 1 },
						advancedOpen:
							$.model.advancedOpen || (found !== undefined && ADVANCED_ROWS.includes(found)),
					}).emit(SettingsModalEvents.Selected({ tab }))
				: $.model,
		ToggledAdvanced: ($, { open }) => $.evolve({ advancedOpen: open }),
		ChangedClient: ($, { settings }) => $.run(SaveClientSettings.make({ settings })),
		ChangedShared: ($, { settings }) => $.run(SaveSharedSettings.make({ settings })),
		PickedTheme: ($, { theme }) => {
			const client = $.queries.client
			const picked = $.send(Theme, PickedTheme({ theme }))
			return AsyncResult.isSuccess(client)
				? picked.run(SaveClientSettings.make({ settings: { ...client.value, theme } }))
				: picked
		},
		PickedLocale: ($, { locale }) => {
			const client = $.queries.client
			return AsyncResult.isSuccess(client)
				? $.run(SaveClientSettings.make({ settings: { ...client.value, locale } }))
				: $.model
		},
		ToggledChecklist: ($, { shown }) => $.run(SetChecklistDismissed.make({ dismissed: !shown })),
		ClickedLogo: ($) => {
			const client = $.queries.client
			if ($.model.logoClicks < 5 || !AsyncResult.isSuccess(client)) {
				return $.evolve({ logoClicks: (clicks) => clicks + 1 })
			}
			const settings = { ...client.value, developerMode: !client.value.developerMode }
			return $.evolve({ logoClicks: () => 0 }).run(SaveClientSettings.make({ settings }))
		},
		Typed: ($, { field, value }) =>
			$.evolve({ drafts: (drafts) => ({ ...drafts, [field]: value }) }),
		Committed: ($, { field }) => {
			const text = $.model.drafts[field]
			const shared = $.queries.shared
			const cleared = $.evolve({ drafts: (drafts) => ({ ...drafts, [field]: undefined }) })
			if (text === undefined || !AsyncResult.isSuccess(shared)) return cleared
			const settings =
				field === 'jvmArgs'
					? { ...shared.value, jvmArgs: parseArgs(text) }
					: { ...shared.value, envVars: parseEnvVars(text) }
			return cleared.run(SaveSharedSettings.make({ settings }))
		},
		Slid: ($, { field, value }) =>
			$.evolve({ sliding: (sliding) => ({ ...sliding, [field]: value }) }),
		Rested: ($, { field, value }) => {
			const rested = $.evolve({ sliding: (sliding) => ({ ...sliding, [field]: undefined }) })
			const { client, shared } = $.queries
			if (field === 'memory') {
				return AsyncResult.isSuccess(shared)
					? rested.run(
							SaveSharedSettings.make({
								settings: { ...shared.value, memory: { maximum: value } },
							}),
						)
					: rested
			}
			return AsyncResult.isSuccess(client)
				? rested.run(SaveClientSettings.make({ settings: { ...client.value, [field]: value } }))
				: rested
		},
		SearchedFlags: ($, { query }) => $.evolve({ flagQuery: () => query }),
		SearchedLanguages: ($, { query }) => $.evolve({ languageQuery: () => query }),
		ClickedOpenFolder: ($, { folder }) => $.run(OpenAppFolder.make({ folder })),
		ClickedExportDebugInfo: ($) => $.send(DebugExports, RequestedDebugExport({ instance: null })),
		ClickedRefresh: ($) => $.run(RetrySettings.make().pipe(Command.asNoop)),
		Failed: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	subscriptions: ({ props, queries: { client, shared } }) => {
		const cause = AsyncResult.isFailure(client)
			? client.cause
			: AsyncResult.isFailure(shared)
				? shared.cause
				: null
		return [
			props.open &&
				cause !== null &&
				Subscription.make('failed-load', causeMessage(cause), (detail) =>
					Stream.make(SettingsMessage.Failed({ detail })),
				),
		]
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { client, shared, accounts, update, info, onboarding } = h.queries
		const developerMode = AsyncResult.isSuccess(client) && client.value.developerMode
		const userId = AsyncResult.isSuccess(accounts)
			? (accounts.value.signedIn?.userId ?? null)
			: null
		const shown: Partial<Record<SettingsTab, boolean>> = {
			featureFlags: developerMode,
			// Only an account can archive.
			archived: userId !== null,
		}
		const tabs = TABS.filter(({ value }) => shown[value] ?? true)
		const selected = tabs.some(({ value }) => value === h.props.tab) ? h.props.tab : 'appearance'
		const pageName = intl.formatMessage(
			tabs.find(({ value }) => value === selected)?.label ?? commonMessages.settingsLabel,
		)
		const macos = AsyncResult.isSuccess(info) && info.value.platform === 'macos'
		const checklistAvailable = AsyncResult.isSuccess(onboarding) && onboarding.value.showChecklist
		const { checklistDismissed } = h.queries
		const checklistShown = AsyncResult.isSuccess(checklistDismissed) && !checklistDismissed.value
		const content = () => {
			const loading = () =>
				h.div
					.class('flex items-center gap-2 text-secondary')
					.children(
						SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
						intl.formatMessage(commonMessages.loadingLabel),
					)
			const unread =
				(AsyncResult.isFailure(client) && !client.waiting) ||
				(AsyncResult.isFailure(shared) && !shared.waiting)
					? Button(h)
							.on('click', SettingsMessage.ClickedRefresh())
							.children(intl.formatMessage(commonMessages.refreshButton))
					: loading()
			const forAccount = <C>(icon: Icon, description: string, tab: (userId: string) => C) =>
				!AsyncResult.isSuccess(accounts)
					? loading()
					: userId === null
						? AccountRequired(h, {
								key: `signed-out-${selected}`,
								// Privacy shows its own settings above it.
								props: { icon, description, hidePattern: selected === 'privacy' },
							})
						: tab(userId)
			switch (selected) {
				case 'account':
					return forAccount(CircleUserIcon, intl.formatMessage(messages.accountSignIn), (id) =>
						h.div
							.class('flex flex-col gap-6')
							.children(
								ProfileTab(h, { key: `profile-${id}`, props: { userId: id } }),
								AccountTab(h, { key: `account-${id}`, props: { userId: id } }),
							),
					)
				case 'cores':
					return forAccount(ServerStackIcon, intl.formatMessage(messages.coresSignIn), () =>
						CoresSettings(h, { key: 'cores', props: {} }),
					)
				case 'archived':
					return HiddenInstancesSettings(h, {
						key: 'archived',
						onEmit: { Opened: () => SettingsMessage.Hid() },
					})
				case 'sharing':
					return forAccount(ShareIcon, intl.formatMessage(messages.sharingSignIn), (id) =>
						SharingTab(h, { key: `sharing-${id}` }),
					)
			}
			if (!AsyncResult.isSuccess(client)) return unread
			const display: DisplayContext = {
				intl,
				client: client.value,
				theme: h.reads.theme.preferred,
				systemTheme: h.reads.theme.system,
				preferredDarkTheme: h.reads.theme.preferredDark,
				signedIn: userId !== null,
				developerMode,
				macos,
				sliding: model.sliding,
			}
			const system: SystemContext = {
				intl,
				client: client.value,
				sliding: model.sliding,
			}
			switch (selected) {
				case 'appearance':
					return AppearanceTab(h, display, { languageQuery: model.languageQuery })
				case 'behavior':
					return BehaviorTab(h, display, { checklistAvailable, checklistShown })
				case 'featureFlags':
					return FeatureFlagsTab(h, display, { query: model.flagQuery })
				case 'privacy':
					return h.div.class('flex flex-col gap-6').children(
						AppPrivacy(h, system),
						forAccount(MessagesSquareIcon, intl.formatMessage(messages.socialSignIn), (id) =>
							SocialTab(h, { key: `social-${id}`, props: { userId: id } }),
						),
					)
				case 'launch':
					return LaunchTab(h, {
						system,
						shared: AsyncResult.isSuccess(shared) ? shared.value : null,
						unread,
						drafts: model.drafts,
						advancedOpen: model.advancedOpen,
						advancedPick:
							model.found !== null && ADVANCED_ROWS.includes(model.found.id) ? model.found.pick : 0,
					})
				case 'storage':
					return StorageTab(h, system)
				case 'troubleshooting':
					return TroubleshootingTab(h, system, {
						exporting: isExporting(h.reads.exports, null),
					})
				case 'sandbox':
					return SandboxSettingsForm(h, {
						key: 'sandbox',
						props: { settings: client.value.sandbox },
						onEmit: {
							Changed: ({ settings }) =>
								SettingsMessage.ChangedClient({
									settings: { ...client.value, sandbox: settings },
								}),
						},
					})
			}
		}
		const downloading =
			AsyncResult.isSuccess(update) && update.value._tag === 'Downloading' ? update.value : null
		return TabbedModal(h, {
			props: {
				open: h.props.open,
				header: intl.formatMessage(commonMessages.settingsLabel),
				hasFooter: true,
				...(h.props.page === undefined ? {} : { opensOnPage: h.props.page }),
				selected,
				search: {
					placeholder: intl.formatMessage(messages.search),
					noResults: intl.formatMessage(messages.noResults),
					entries: [
						...searchEntries(intl, [
							...(macos ? ['native-decorations'] : []),
							...(checklistAvailable ? [] : ['show-getting-started-checklist']),
						]),
						...tabs.map(({ value, label }) => ({
							id: value,
							tab: value,
							title: intl.formatMessage(label),
						})),
					],
				},
				tabs: tabs.map((tab) => ({
					value: tab.value,
					label: intl.formatMessage(tab.label),
					icon: tab.icon,
					category: intl.formatMessage(messages[tab.category]),
					...(tab.beta ? { badge: intl.formatMessage(commonMessages.beta) } : {}),
				})),
			},
			onEmit: {
				Hide: () => SettingsMessage.Hid(),
				AfterHide: () => SettingsMessage.AfterHid(),
				Selected: ({ value, found }) => SettingsMessage.PickedTab({ tab: value, found }),
			},
			slots: {
				content: h.div
					.attrs({ role: 'region', 'aria-label': pageName })
					.class('outline-none')
					.children(
						content(),
						// Its own element, as a new key on the page would cut off an install running there.
						model.found !== null &&
							h.span
								.key(`found-${model.found.pick}`)
								.class('hidden')
								.onMount(
									RevealSetting({ id: model.found.id }).pipe(
										Mount.map(() => SettingsMessage.Done()),
									),
								),
					),
				footer: h.div.class('mt-auto text-sm text-secondary').children(
					downloading !== null &&
						h.div
							.class('mb-3')
							.children(
								h.p
									.class('m-0 mb-2')
									.children(
										intl.formatMessage(messages.downloading, { version: downloading.version }),
									),
								ProgressBar(h, { progress: downloading.progress }),
							),
					developerMode &&
						h.p
							.class('m-0 mb-2 font-semibold text-brand')
							.children(intl.formatMessage(messages.developerModeEnabled)),
					h.div.class('flex items-center gap-3').children(
						h.button
							.attrs({
								type: 'button',
								'aria-label': intl.formatMessage(messages.developerModeButton),
							})
							.class(
								'm-0 cursor-pointer border-none bg-transparent p-0 transition-transform active:scale-95',
								developerMode ? 'text-brand' : 'text-secondary',
							)
							.on('click', SettingsMessage.ClickedLogo())
							.children(
								h.span
									.class('text-xl font-extrabold leading-6 tracking-tight')
									.children('amberite'),
							),
						AsyncResult.isSuccess(info) &&
							h.div
								.class('min-w-0 text-xs')
								.children(
									h.p.class('m-0 truncate').children(info.value.version),
									h.p
										.class('m-0 truncate')
										.children(`${platformName(intl, info.value)} ${info.value.osVersion}`),
								),
					),
				),
			},
		})
	},
})

export const SettingsModal = SettingsModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchClientSettings.layer,
			WatchSharedSettings.layer,
			WatchAccounts.layer,
			WatchAppUpdate.layer,
			GetAppInfo.layer,
			ChecklistDismissed.layer,
			SetChecklistDismissed.layer,
			WatchOnboarding.layer,
			RetrySettings.layer,
			SaveClientSettings.layer,
			SaveSharedSettings.layer,
			OpenAppFolder.layer,
		),
	),
)
