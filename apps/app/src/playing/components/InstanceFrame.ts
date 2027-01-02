import { serversOnCores } from '@amberite/client-runtime/instanceList'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { WatchAccounts, WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { GetProjectV3 } from '@amberite/client-runtime/queries/modrinth'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { CoreServers } from '@amberite/client-runtime/servers'
import {
	IconConfig,
	type Instance,
	SharedInstanceUnavailableReason,
} from '@amberite/contracts/engine'
import type { ProjectV3 } from '@amberite/contracts/modrinth'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderActions } from '@amberite/ui/components/base/page-header/page-header-actions'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import LayoutTemplateIcon from '@modrinth/assets/icons/layout-template.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Head, Router, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { ServerSwitch } from '../../servers/components/ServerSwitch.ts'
import { isUp, playAddress } from '../../servers/servers.ts'
import { PageLoadingBar } from '../../shell/page-layout.ts'
import { CheckShare } from '../../sharing/checkShare.ts'
import { ShareFailed, shareFailedNotification } from '../../sharing/share-errors.ts'
import { instanceHistory, playShareId } from '../../sharing/history.ts'
import { isInstalling, isListed } from '../instance.ts'
import {
	ActionFailed,
	ChangeInstanceIcon,
	CreateShortcut,
	JoinServerProject,
	playedProjectOf,
	PlayInstance,
	RemoveInstance,
	RepairInstance,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { messages as libraryMessages } from '../libraryText.ts'
import { DeleteInstanceModal } from './DeleteInstanceModal.ts'
import { DuplicateInstanceModal } from './DuplicateInstanceModal.ts'
import { ExportModpackModal } from './ExportModpackModal.ts'
import { SettingsTab } from '../../settings/message.ts'
import { InstanceBanners, isWrongAccount } from '../../sharing/components/InstanceBanners.ts'
import { coresOf, serversOf } from '../../sharing/linked-servers.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import {
	instanceBadge,
	loaderItem,
	playedItems,
	type PlayedServer,
	serverItems,
} from './instanceHeader.ts'
import { folderOption, iconOptions } from './instanceMenu.ts'
import {
	ClosedInstanceSettings,
	InstanceSettings,
	OpenedInstanceSettings,
} from '../openInstanceSettings.ts'
import { JumpServer } from '../jumpIn.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'
import { LaunchErrorModal } from './LaunchErrorModal.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'
import { type Stop, stopOf } from '../stop.ts'

const messages = defineMessages({
	overviewTab: { id: 'app.instance.tab.overview', defaultMessage: 'Overview' },
	contentTab: { id: 'app.instance.tab.content', defaultMessage: 'Content' },
	filesTab: { id: 'app.instance.tab.files', defaultMessage: 'Files' },
	screenshotsTab: { id: 'app.instance.tab.screenshots', defaultMessage: 'Screenshots' },
	worldsTab: { id: 'app.instance.tab.worlds', defaultMessage: 'Worlds' },
	logsTab: { id: 'app.instance.tab.logs', defaultMessage: 'Logs' },
	playersTab: { id: 'app.instance.tab.players', defaultMessage: 'Players' },
	historyTab: { id: 'app.instance.tab.history', defaultMessage: 'History' },
	instanceSettings: { id: 'instance.action.settings', defaultMessage: 'Instance settings' },
	moreActions: { id: 'instance.action.more-actions', defaultMessage: 'More actions' },
	instanceActions: { id: 'app.instance.actions-label', defaultMessage: 'Instance actions' },
	play: { id: 'app.instance.action.play', defaultMessage: 'Play' },
	edit: { id: 'app.instance.action.edit', defaultMessage: 'Edit' },
	repair: { id: 'instance.action.repair', defaultMessage: 'Repair' },
	lockedPlayTooltip: {
		id: 'instance.locked.play-tooltip',
		defaultMessage: 'This instance has been locked',
	},
	starting: { id: 'instance.action.starting', defaultMessage: 'Starting...' },
	launchInstance: { id: 'instance.action.launch-instance', defaultMessage: 'Launch instance' },
	serverOfflineTitle: {
		id: 'app.instance.server.offline.title',
		defaultMessage: 'Server is offline',
	},
	serverOfflineDescription: {
		id: 'app.instance.server.offline.description',
		defaultMessage:
			'This server is currently offline. You can still launch Minecraft, but you may not be able to connect.',
	},
	launchAnyway: {
		id: 'app.instance.server.offline.launch-anyway',
		defaultMessage: 'Launch anyway',
	},
	exportModpack: { id: 'app.instance.action.export-modpack', defaultMessage: 'Export modpack' },
	createShortcut: { id: 'app.instance.action.create-shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: {
		id: 'app.instance.action.shortcut-created',
		defaultMessage: 'Shortcut created',
	},
})

/** The tab of the instance page that a route shows. */
export const InstanceTab = Schema.Literals([
	'overview',
	'content',
	'files',
	'screenshots',
	'worlds',
	'logs',
	'share',
	'history',
])
export type InstanceTab = typeof InstanceTab.Type

/** The header's menus: the Play button's, the More button's, and the one a right-click opens. */
const HeaderMenu = Schema.Literals(['play', 'more', 'context'])

const Message = UiSchema.TaggedEnum({
	/** `join` goes straight to the server the instance plays. */
	ClickedPlay: { join: Schema.Boolean },
	LaunchedOffline: {},
	ClosedOffline: {},
	CheckedShare: { hasUpdate: Schema.Boolean },
	FailedCheck: { failed: ShareFailed },
	ClickedStop: { force: Schema.Boolean },
	ClickedOpenSettings: {},
	ToggledMenu: { menu: Schema.NullOr(HeaderMenu) },
	ToggledIconMenu: { open: Schema.Boolean },
	HeldShift: { held: Schema.Boolean },
	ClosedSettings: {},
	ClickedRepair: {},
	UsedFolder: { use: Schema.Literals(['open', 'copy']) },
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClickedDuplicate: {},
	ClosedDuplicate: {},
	ClickedExport: {},
	ClosedExport: {},
	ClickedCreateShortcut: {},
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	FailedShortcut: { reason: Schema.String },
	ClickedDelete: {},
	OpenedAppSettings: { tab: SettingsTab },
	ConfirmedDelete: {},
	CancelledDelete: {},
	ReviewedUpdate: {},
	ClosedUpdate: { updated: Schema.Boolean },
	ClosedMinecraftRequired: {},
	NeededMinecraftAccount: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
	FailedAction: { reason: Schema.String },
	ListedInstances: {},
	/** The instance is not there, or the tab is one it no longer has. */
	LostInstance: {},
	LostTab: {},
	FollowedSettingsLink: {},
	FinishedAction: {},
})
type Message = typeof Message.Type

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed) => Message.FailedAction({ reason: error.reason }),
})

const play = (instanceId: string, address: string | null = null) =>
	PlayInstance.make({
		instanceId,
		quickPlay: address === null ? { _tag: 'None' } : { _tag: 'Server', address },
	}).pipe(played)

const played = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed | MinecraftAccountRequired) =>
		error._tag === 'MinecraftAccountRequired'
			? Message.NeededMinecraftAccount()
			: Message.FailedPlay({ failure: error }),
})

const InstanceFrameEvents = UiSchema.TaggedEnum({
	/** The instance settings asked for the App settings, on the tab its section follows. */
	OpenAppSettings: { tab: SettingsTab },
})

/** Back to Home, after the instance is gone. */
export class GoHome extends Command.Service<GoHome>()('playing/GoHome', {}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Router.Router,
			(router) => () =>
				router.navigate(AppRoute.Home.href(), { replace: true }).pipe(Effect.asVoid),
		),
	)
}

/**
 * The instance page around its tabs: the header with the play button and the instance's
 * actions, the tab bar, and the tab the route shows in the `default` slot. Keyed by the
 * instance, so switching tabs keeps its state. Each tab's body belongs to its feature.
 */
export const InstanceFrameNoDeps = Html.component({
	name: 'InstanceFrame',
	props: Schema.Struct({
		instanceId: Schema.String,
		tab: InstanceTab,
		/** The current path, so the tab bar marks its tab. */
		path: Schema.String,
		/** The link asked for the instance's settings. */
		openSettings: Schema.optional(Schema.Boolean),
		/** The tab shows one of the instance's servers, which brings its own switch between them. */
		serverPicked: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		minecraftRequired: Schema.Boolean,
		launchFailure: Schema.NullOr(ActionFailed),
		/** The launch under way joins the server. */
		joining: Schema.Boolean,
		/** The popup about a stopped server is open. */
		serverOffline: Schema.Boolean,
		/** Why the share could not be checked on the last Play. */
		unavailable: Schema.NullOr(SharedInstanceUnavailableReason),
		/** The share's update is open, on the way to playing or on its own. */
		updating: Schema.NullOr(Schema.Literals(['play', 'download'])),
		menu: Schema.NullOr(HeaderMenu),
		/** The menu beside "Edit icon" is open. */
		iconMenu: Schema.Boolean,
		/** Shift is held, followed only while a menu is open. */
		shift: Schema.Boolean,
		iconEditor: Schema.Boolean,
		duplicating: Schema.Boolean,
		/** Counts each copy, so the dialog starts from the instance each time. */
		duplicateRun: Schema.Number,
		deleting: Schema.Boolean,
		exporting: Schema.Boolean,
		/** Counts each export, so the modal starts from the instance each time. */
		exportRun: Schema.Number,
		/** Whether a list had the instance yet. One just made can open before the list catches up. */
		listed: Schema.Boolean,
	}),
	message: Message,
	events: InstanceFrameEvents,
	slots: ['default'],
	reads: { intl: I18n, settings: InstanceSettings },
	queries: {
		instances: {
			query: LocalInstances,
			args: () => ({}),
			onChange: (result) => (AsyncResult.isSuccess(result) ? Message.ListedInstances() : undefined),
		},
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
		accounts: { query: WatchAccounts, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
		/** The server project the instance was made for. */
		project: {
			query: GetProjectV3,
			args: ({ props, queries }) => {
				const id = playedProjectOf(findInstance(queries.instances, props.instanceId)?.link)
				return id === null ? undefined : { id }
			},
		},
		ping: {
			query: JumpServer,
			args: ({ props, queries }) => {
				const address = playedServer(queries, props.instanceId)?.address ?? null
				return address === null ? undefined : { instanceId: props.instanceId, address }
			},
		},
	},
	// Leaving ends the update it follows, which then never closes the dialog.
	restore: (model) => ({ ...model, updating: null }),
}).make({
	init: () => ({
		minecraftRequired: false,
		launchFailure: null,
		joining: false,
		serverOffline: false,
		unavailable: null,
		updating: null,
		menu: null,
		iconMenu: false,
		shift: false,
		iconEditor: false,
		duplicating: false,
		duplicateRun: 0,
		deleting: false,
		exporting: false,
		exportRun: 0,
		listed: false,
	}),
	update: {
		ClickedPlay: ($, { join }) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			if (
				instance === undefined ||
				instance.launchBlocked ||
				isListed($.queries.launching, instance.id)
			)
				return $.model
			const next = $.evolve({ joining: join, menu: null })
			const server = playedServer($.queries, instance.id)
			if (server?.running === false) return next.evolve({ serverOffline: true })
			if (!join || server?.project === undefined) return next.run(checkOrPlay($, instance, join))
			return next.run(
				JoinServerProject.make({ projectId: server.project.id, instanceId: instance.id }).pipe(
					played,
				),
			)
		},
		LaunchedOffline: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			const next = $.evolve({ serverOffline: false })
			return instance === undefined ? next : next.run(checkOrPlay($, instance, $.model.joining))
		},
		ClosedOffline: ($) => $.evolve({ serverOffline: false }),
		CheckedShare: ($, { hasUpdate }) => {
			const { instanceId } = $.props
			const next = $.evolve({ unavailable: null })
			return hasUpdate &&
				findInstance($.queries.instances, instanceId)?.sharedInstance?.role === 'member'
				? next.evolve({ updating: 'play' })
				: next.run(launch($))
		},
		// When the share can't be read, the user plays what they have.
		FailedCheck: ($, { failed }) => {
			const owner =
				findInstance($.queries.instances, $.props.instanceId)?.sharedInstance?.role === 'owner'
			const told = shareFailedNotification($.reads.intl, failed, owner)
			switch (failed.kind) {
				case 'deleted':
					// Its owner no longer shares it. A member hears it once: what they have stays playable.
					return owner || $.model.unavailable === 'deleted'
						? $.run(launch($))
						: $.evolve({ unavailable: failed.kind }).send(Notifications, told)
				case 'accessRevoked':
				case 'quarantined':
					return $.evolve({ unavailable: failed.kind }).send(Notifications, told)
				default:
					return $.send(Notifications, told).run(launch($))
			}
		},
		ReviewedUpdate: ($) => $.evolve({ updating: 'download' }),
		ClosedUpdate: ($, { updated }) => {
			const next = $.evolve({ updating: null })
			return updated && $.model.updating === 'play' ? next.run(launch($)) : next
		},
		ClickedStop: ($, { force }) =>
			$.run(StopInstance.make({ instanceId: $.props.instanceId, force }).pipe(finished)),
		ClickedOpenSettings: ($) => $.send(InstanceSettings, OpenedInstanceSettings({})),
		ClosedSettings: ($) => $.send(InstanceSettings, ClosedInstanceSettings()),
		ClickedRepair: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			return instance === undefined || instance.contentLocked
				? $.model
				: $.run(
						RepairInstance.make({
							instanceId: instance.id,
							force: false,
							pack: instance.installStage === 'packInstalled' ? undefined : packOf(instance),
						}).pipe(finished),
					)
		},
		UsedFolder: ($, { use }) =>
			$.run(UseInstanceFolder.make({ instanceId: $.props.instanceId, use }).pipe(finished)),
		ClickedIcon: ($, { change }) =>
			$.run(
				ChangeInstanceIcon.make({ instanceId: $.props.instanceId, change }).pipe(
					Command.match({
						onSuccess: () => Message.FinishedAction(),
						onFailure: ({ reason }) => Message.FailedAction({ reason }),
					}),
				),
			),
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.run(
				SaveEditedIcon.make({ instanceId: $.props.instanceId, config, symbolAsset }).pipe(
					Command.match({
						onSuccess: () => Message.ToggledIconEditor({ open: false }),
						onFailure: ({ reason }) => Message.FailedAction({ reason }),
					}),
				),
			),
		ClickedDuplicate: ($) =>
			$.evolve({ duplicating: true, duplicateRun: $.model.duplicateRun + 1 }),
		ClosedDuplicate: ($) => $.evolve({ duplicating: false }),
		ClickedExport: ($) => $.evolve({ exporting: true, exportRun: $.model.exportRun + 1 }),
		ClosedExport: ($) => $.evolve({ exporting: false }),
		ClickedCreateShortcut: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			if (instance === undefined) return $.model
			return $.run(
				CreateShortcut.make({ instanceId: instance.id, name: instance.name }).pipe(
					Command.match({
						onSuccess: (path) => Message.CreatedShortcut({ path }),
						onFailure: ({ reason }) => Message.FailedShortcut({ reason }),
					}),
				),
			)
		},
		CreatedShortcut: ($, { path }) =>
			path === null
				? $.model
				: $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.shortcutCreated),
								type: 'success',
							},
						}),
					),
		FailedShortcut: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(libraryMessages.shortcutFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		ToggledMenu: ($, { menu }) => $.evolve({ menu, iconMenu: false, shift: false }),
		ToggledIconMenu: ($, { open }) => $.evolve({ iconMenu: open }),
		HeldShift: ($, { held }) => (held === $.model.shift ? $.model : $.evolve({ shift: held })),
		ClickedDelete: ($) => $.evolve({ deleting: true }),
		OpenedAppSettings: ($, { tab }) =>
			$.send(InstanceSettings, ClosedInstanceSettings()).emit(
				InstanceFrameEvents.OpenAppSettings({ tab }),
			),
		CancelledDelete: ($) => $.evolve({ deleting: false }),
		ConfirmedDelete: ($) =>
			$.evolve({ deleting: false }).run(
				RemoveInstance.make({ instanceId: $.props.instanceId }).pipe(finished),
			),
		FinishedAction: ($) => $.model,
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedPlay: ($, { failure }) => $.evolve({ launchFailure: () => failure }),
		ClosedLaunchError: ($) => $.evolve({ launchFailure: () => null }),
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		// The instance was deleted, here or elsewhere.
		ListedInstances: ($) => {
			if (!AsyncResult.isSuccess($.queries.instances)) return $.model
			if (findInstance($.queries.instances, $.props.instanceId) !== undefined)
				return $.model.listed ? $.model : $.evolve({ listed: true })
			return $.model.listed ? $.run(GoHome.make()) : $.model
		},
		LostInstance: ($) => $.run(GoHome.make()),
		LostTab: ($) => $.run(toContent($.props.instanceId)),
		FollowedSettingsLink: ($) =>
			$.send(InstanceSettings, OpenedInstanceSettings({})).run(toContent($.props.instanceId)),
	},
	subscriptions: ({ model, props, queries }) => [
		// A new instance's page can open before the list has it.
		AsyncResult.isSuccess(queries.instances) &&
			findInstance(queries.instances, props.instanceId) === undefined &&
			!model.listed &&
			Subscription.make('missing', props.instanceId, () =>
				Stream.fromEffect(Effect.as(Effect.sleep('2 seconds'), Message.LostInstance())),
			),
		lostTab(props, queries) &&
			Subscription.make('lost-tab', props.tab, () => Stream.succeed(Message.LostTab())),
		props.openSettings === true &&
			Subscription.make('settings-link', null, () =>
				Stream.succeed(Message.FollowedSettingsLink()),
			),
		...(model.menu === null
			? []
			: [
					HtmlSubscription.onDocument('keydown', ({ key }) =>
						key === 'Shift' ? Message.HeldShift({ held: true }) : undefined,
					),
					HtmlSubscription.onDocument('keyup', ({ key }) =>
						key === 'Shift' ? Message.HeldShift({ held: false }) : undefined,
					),
					HtmlSubscription.onWindow('blur', () => Message.HeldShift({ held: false })),
				]),
	],
	head: (h) => {
		const instance = findInstance(h.queries.instances, h.props.instanceId)
		return instance === undefined ? [] : [Head.title(instance.name)]
	},
	view: (h, model) => {
		const { intl, settings } = h.reads
		const instance = findInstance(h.queries.instances, h.props.instanceId)
		if (instance === undefined) return h.div.class('contents').children(PageLoadingBar(h, true))
		const stop = stopOf(
			intl,
			AsyncResult.getOrElse(h.queries.processes, () => []),
			instance.id,
			(force) => Message.ClickedStop({ force }),
		)
		const starting =
			isListed(h.queries.launching, instance.id) ||
			h.isRunning(PlayInstance) ||
			h.isRunning(JoinServerProject) ||
			h.isRunning(CheckShare)
		const appSettings = AsyncResult.isSuccess(h.queries.settings) ? h.queries.settings.value : null
		const server = playedServer(h.queries, instance.id)
		const id = instance.id
		const servers = serversOf(instance, h.queries.cores, h.queries.servers)
		const { tab } = h.props
		const tabs = [
			{
				label: intl.formatMessage(messages.overviewTab),
				href: AppRoute.InstanceOverview.href({ params: { id } }),
				icon: LayoutTemplateIcon,
				shown: servers.length > 0,
			},
			{
				label: intl.formatMessage(messages.contentTab),
				href: AppRoute.InstanceContent.href({ params: { id } }),
				icon: BoxesIcon,
			},
			{
				label: intl.formatMessage(messages.filesTab),
				href: AppRoute.InstanceFiles.href({ params: { id } }),
				icon: FolderOpenIcon,
				shown: appSettings?.showFilesTabInInstances === true,
			},
			{
				label: intl.formatMessage(messages.screenshotsTab),
				href: AppRoute.InstanceScreenshots.href({ params: { id } }),
				icon: ImageIcon,
				shown: appSettings?.showScreenshotsTabInInstances === true,
			},
			{
				label: intl.formatMessage(messages.worldsTab),
				href: AppRoute.InstanceWorlds.href({ params: { id } }),
				icon: GlobeIcon,
				// Its servers are only there.
				shown: appSettings?.showWorldsTabInInstances === true || servers.length > 0,
			},
			{
				label: intl.formatMessage(messages.logsTab),
				href: AppRoute.InstanceLogs.href({ params: { id } }),
				icon: TerminalSquareIcon,
			},
			{
				label: intl.formatMessage(messages.playersTab),
				href: AppRoute.InstanceShare.href({ params: { id } }),
				icon: UsersIcon,
				shown:
					!instance.quarantined &&
					instance.sharedInstance?.role !== 'member' &&
					instance.link?._tag !== 'ServerProject' &&
					instance.link?._tag !== 'ServerProjectModpack',
			},
			{
				label: intl.formatMessage(messages.historyTab),
				href: AppRoute.InstanceHistory.href({ params: { id } }),
				icon: HistoryIcon,
				shown:
					!instance.quarantined &&
					instanceHistory(instance, serversOnCores(coresOf(h.queries.cores), h.queries.servers)) !==
						null,
			},
		]
		// The logs' console takes what is left of the window.
		const fills = tab === 'logs'
		const showPlayTime = appSettings?.showPlayTime === true
		return h.div.class(fills && 'flex min-h-full flex-col').children(
			ActionMenu(h, {
				key: 'context',
				label: intl.formatMessage(messages.instanceActions),
				align: 'start',
				atPointer: true,
				open: model.menu === 'context',
				onOpenChange: (open) => Message.ToggledMenu({ menu: open ? 'context' : null }),
				options: [
					...(stop
						? [{ ...stop, id: 'stop', icon: StopCircleIcon, danger: true }]
						: instance.contentLocked
							? []
							: [
									{
										id: 'play',
										label: intl.formatMessage(messages.play),
										icon: PlayIcon,
										brand: true,
										onPick: Message.ClickedPlay({ join: false }),
									},
								]),
					{
						id: 'edit',
						label: intl.formatMessage(messages.edit),
						icon: EditIcon,
						divided: stop !== undefined || !instance.contentLocked,
						onPick: Message.ClickedOpenSettings(),
					},
					folderOption(intl, model.shift, (use) => Message.UsedFolder({ use })),
				],
				view: ({ context }) =>
					context(h.div)
						.class('p-6 pb-4')
						.children(
							header(h, intl, instance, {
								stop,
								starting,
								showPlayTime,
								model,
								server,
								ping: h.queries.ping,
							}),
						),
			}),
			h.div.class('px-6').children(
				h.div.class('pb-4').children(NavTabs(h, { props: { links: tabs, route: h.props.path } })),
				InstanceBanners(h, {
					key: 'banners',
					props: { instance, unavailable: model.unavailable },
					onEmit: {
						ReviewUpdate: () => Message.ReviewedUpdate(),
						Delete: () => Message.ClickedDelete(),
					},
				}),
			),
			h.div.class('px-6 pb-6', fills && 'flex flex-1 flex-col').children(
				servers.length > 0 &&
					h.props.serverPicked !== true &&
					(tab === 'content' || tab === 'files' || tab === 'share') &&
					h.div
						.key('server-switch')
						.class('flex min-h-[42px] items-center pb-4')
						.children(
							ServerSwitch(h, {
								intl,
								inside: {
									instanceId: id,
									instanceName: instance.name,
									servers: servers.map(({ server }) => ({
										id: server.serverId,
										name: server.name,
									})),
								},
								page: tab === 'share' ? 'access' : tab,
								picked: null,
							}),
						),
				h.slots.default,
			),
			model.updating !== null &&
				UpdateModal(h, {
					key: 'update',
					props: { instanceId: instance.id },
					onEmit: { Closed: ({ updated }) => Message.ClosedUpdate({ updated }) },
				}),
			ConfirmModal(h, {
				key: 'server-offline',
				props: {
					open: model.serverOffline,
					title: intl.formatMessage(messages.serverOfflineTitle),
					description: intl.formatMessage(messages.serverOfflineDescription),
					proceedIcon: PlayIcon,
					proceedLabel: intl.formatMessage(messages.launchAnyway),
					danger: false,
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.LaunchedOffline(),
					Hide: () => Message.ClosedOffline(),
					AfterHide: () => undefined,
				},
			}),
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			LaunchErrorModal(h, {
				key: 'launch-error',
				props: { failure: model.launchFailure },
				onEmit: { Closed: () => Message.ClosedLaunchError() },
			}),
			InstanceSettingsModal(h, {
				key: `settings:${settings.run}`,
				props: {
					open: settings.open,
					section: settings.section,
					instance,
					deleting: h.isRunning(RemoveInstance),
				},
				onEmit: {
					Closed: () => Message.ClosedSettings(),
					Duplicate: () => Message.ClickedDuplicate(),
					Delete: () => Message.ClickedDelete(),
					OpenAppSettings: ({ tab }) => Message.OpenedAppSettings({ tab }),
				},
			}),
			DuplicateInstanceModal(h, {
				key: `duplicate:${model.duplicateRun}`,
				props: { open: model.duplicating, instance },
				onEmit: { Closed: () => Message.ClosedDuplicate() },
			}),
			IconEditorModal(h, {
				key: 'icon-editor',
				props: {
					open: model.iconEditor,
					config: instance.iconConfig,
					recents: AsyncResult.isSuccess(h.queries.recentIcons) ? h.queries.recentIcons.value : [],
					saving: h.isRunning(SaveEditedIcon),
				},
				onEmit: {
					Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
					Hide: () => Message.ToggledIconEditor({ open: false }),
				},
			}),
			model.exporting &&
				ExportModpackModal(h, {
					key: `export:${model.exportRun}`,
					props: { open: model.exporting, instance },
					onEmit: { Closed: () => Message.ClosedExport() },
				}),
			DeleteInstanceModal(h, {
				key: 'delete',
				props: { open: model.deleting, instances: [instance] },
				onEmit: {
					Confirmed: () => Message.ConfirmedDelete(),
					Closed: () => Message.CancelledDelete(),
				},
			}),
		)
	},
})

const findInstance = (
	result: AsyncResult.AsyncResult<ReadonlyArray<Instance>, never>,
	instanceId: string,
) =>
	AsyncResult.isSuccess(result)
		? result.value.find((instance) => instance.id === instanceId)
		: undefined

type Queries = Parameters<typeof playedServer>[0]

/**
 * The server the instance is for: the one on the account's Cores whose share it follows, or its
 * server project's. Null for any other instance.
 */
const playedServer = (
	{
		instances,
		cores,
		servers,
		project,
	}: {
		readonly instances: Parameters<typeof findInstance>[0]
		readonly cores: Parameters<typeof coresOf>[0]
		readonly servers: Parameters<typeof serversOnCores>[1]
		readonly project: AsyncResult.AsyncResult<ProjectV3, unknown>
	},
	instanceId: string,
): (PlayedServer & { readonly project?: ProjectV3 }) | null => {
	const instance = findInstance(instances, instanceId)
	const share = instance?.sharedInstance?.id
	const hosted =
		share !== undefined &&
		serversOnCores(coresOf(cores), servers).find(
			({ server }) => server.linkedInstance === null && server.sharedInstanceId === share,
		)
	if (hosted)
		return {
			address: playAddress(hosted.server),
			region: null,
			running: hosted.online ? isUp(hosted.server.power) : null,
		}
	if (playedProjectOf(instance?.link) === null || !AsyncResult.isSuccess(project)) return null
	const { minecraftServer, minecraftJavaServer } = project.value
	return minecraftServer
		? {
				address: minecraftJavaServer?.address ?? null,
				region: minecraftServer.region ?? null,
				project: project.value,
			}
		: null
}

/** The modpack the instance follows, to install it again. */
const packOf = ({ link, name }: Instance) => {
	const pack = { _tag: 'FromVersionId', title: name, iconUrl: null } as const
	return link?._tag === 'ModrinthModpack'
		? { ...pack, projectId: link.projectId, versionId: link.versionId }
		: link?._tag === 'ServerProjectModpack'
			? { ...pack, projectId: link.contentProjectId, versionId: link.contentVersionId }
			: undefined
}

/** Whether the tab that shows is one this instance no longer has, once that is known. */
const lostTab = (
	{ instanceId, tab }: { readonly instanceId: string; readonly tab: InstanceTab },
	queries: Queries,
) => {
	const instance = findInstance(queries.instances, instanceId)
	if (instance === undefined || (tab !== 'overview' && tab !== 'share' && tab !== 'history'))
		return false
	const answered =
		!AsyncResult.isInitial(queries.cores) &&
		queries.servers.every(({ result }) => !AsyncResult.isInitial(result))
	if (tab === 'overview')
		return answered && serversOf(instance, queries.cores, queries.servers).length === 0
	if (instance.quarantined) return true
	if (tab === 'share') return false
	const known = playShareId(instance) === null || answered
	return (
		known &&
		instanceHistory(instance, serversOnCores(coresOf(queries.cores), queries.servers)) === null
	)
}

const toContent = (id: string) =>
	Router.replace(AppRoute, { _tag: 'InstanceContent', params: { id }, search: {} }).pipe(
		Command.asNoop,
	)

/** Starts the game the way the last Play asked for. */
const launch = ({
	props: { instanceId },
	model: { joining },
	queries,
}: {
	readonly props: { readonly instanceId: string }
	readonly model: { readonly joining: boolean }
	readonly queries: Queries
}) => play(instanceId, joining ? playedServer(queries, instanceId)?.address : null)

/** Starts the game, after asking whether the share it follows is still there and has an update. */
const checkOrPlay = (
	{
		queries,
	}: {
		readonly queries: Queries & { readonly accounts: Parameters<typeof isWrongAccount>[1] }
	},
	instance: Instance,
	join: boolean,
) =>
	instance.sharedInstance !== null &&
	!instance.quarantined &&
	AsyncResult.isSuccess(queries.accounts) &&
	queries.accounts.value.signedIn !== null &&
	!isWrongAccount(instance, queries.accounts)
		? CheckShare.make({ instanceId: instance.id }).pipe(
				Command.match({
					onSuccess: (hasUpdate) => Message.CheckedShare({ hasUpdate }),
					onFailure: (failed) => Message.FailedCheck({ failed }),
				}),
			)
		: play(instance.id, join ? playedServer(queries, instance.id)?.address : null)

/** The header: icon, name, badges, what the instance runs and when it last ran, and actions. */
const header = (
	h: Html.H<Message>,
	intl: VIntl,
	instance: Instance,
	{
		stop,
		starting,
		showPlayTime,
		model,
		server,
		ping,
	}: {
		readonly stop: Stop<Message> | undefined
		readonly starting: boolean
		readonly showPlayTime: boolean
		readonly model: {
			readonly menu: typeof HeaderMenu.Type | null
			readonly iconMenu: boolean
			readonly shift: boolean
		}
		readonly server: PlayedServer | null
		readonly ping: AsyncResult.AsyncResult<typeof JumpServer.success.Type, unknown>
	},
) => {
	const brand = { type: 'colored', color: 'brand', size: 'xl' } as const
	const playNow = (join: boolean) =>
		Button(h, brand)
			.on('click', Message.ClickedPlay({ join }))
			.children(PlayIcon(h), intl.formatMessage(commonMessages.playButton))
	const playButton = stop
		? Button(h, { type: 'colored', color: 'red', size: 'xl', disabled: stop.disabled })
				.on('click', stop.onPick)
				.children(StopCircleIcon(h), stop.label)
		: isInstalling(instance)
			? Button(h, { type: 'colored', color: 'brand', size: 'xl', disabled: true }).children(
					intl.formatMessage(commonMessages.installingLabel),
				)
			: instance.launchBlocked
				? Tooltip(h, {
						key: 'locked',
						text: intl.formatMessage(messages.lockedPlayTooltip),
						trigger: Button(h, { type: 'colored', color: 'brand', size: 'xl' })
							.attr('aria-disabled', 'true')
							.class('opacity-50')
							.children(PlayIcon(h), intl.formatMessage(commonMessages.playButton)),
					})
				: instance.installStage !== 'installed'
					? Button(h, {
							type: 'colored',
							color: 'brand',
							size: 'xl',
						})
							.on('click', Message.ClickedRepair())
							.children(DownloadIcon(h), intl.formatMessage(messages.repair))
					: starting
						? Button(h, { type: 'colored', color: 'brand', size: 'xl', disabled: true }).children(
								intl.formatMessage(messages.starting),
							)
						: server === null
							? playNow(false)
							: SplitButton(h, {
									key: 'play',
									...brand,
									primary: playNow(true),
									menuLabel: intl.formatMessage(messages.launchInstance),
									open: model.menu === 'play',
									onOpenChange: (open) => Message.ToggledMenu({ menu: open ? 'play' : null }),
									options: [
										{
											id: 'launch_instance',
											label: intl.formatMessage(messages.launchInstance),
											icon: PlayIcon,
											onPick: Message.ClickedPlay({ join: false }),
										},
									],
								})
	const settingsLabel = intl.formatMessage(messages.instanceSettings)
	const moreLabel = intl.formatMessage(messages.moreActions)
	return PageHeader<Message, FileUrls.FileUrls>(h, {
		title: instance.name,
		rowClass: 'md:items-center',
		leading: [
			InstanceIcon(h, {
				props: {
					instanceId: instance.id,
					name: instance.name,
					iconPath: instance.iconPath,
					size: '64px',
				},
			}),
		],
		badges: [instanceBadge(h, intl, instance)],
		metadata: [
			PageHeaderMetadata(h).children(
				server === null
					? [loaderItem(h, intl, instance), ...playedItems(h, intl, instance, { showPlayTime })]
					: serverItems(h, intl, instance, server, {
							pinged: !AsyncResult.isInitial(ping),
							status: AsyncResult.isSuccess(ping) ? ping.value.status : null,
							showPlayTime,
						}),
			),
		],
		actions: [
			PageHeaderActions(h).children(
				playButton,
				Tooltip(h, {
					key: 'settings',
					text: settingsLabel,
					trigger: IconButton(h, { label: settingsLabel, size: 'xl' })
						.on('click', Message.ClickedOpenSettings())
						.children(SettingsIcon(h)),
				}),
				ActionMenu(h, {
					key: 'more',
					label: moreLabel,
					open: model.menu === 'more',
					onOpenChange: (open) => Message.ToggledMenu({ menu: open ? 'more' : null }),
					options: [
						folderOption(intl, model.shift, (use) => Message.UsedFolder({ use })),
						{
							id: 'edit-icon',
							label: intl.formatMessage(libraryMessages.editIcon),
							icon: EditIcon,
							submenu: {
								open: model.menu === 'more' && model.iconMenu,
								onOpenChange: (open) => Message.ToggledIconMenu({ open }),
								options: iconOptions<Message>(intl, instance, {
									onChange: (change) => Message.ClickedIcon({ change }),
									onEdit: Message.ToggledIconEditor({ open: true }),
								}),
							},
						},
						{
							id: 'duplicate',
							label: intl.formatMessage(libraryMessages.duplicate),
							icon: CopyIcon,
							disabled: instance.installStage !== 'installed' || instance.quarantined,
							onPick: Message.ClickedDuplicate(),
						},
						...(instance.quarantined
							? []
							: [
									{
										id: 'export-mrpack',
										label: intl.formatMessage(messages.exportModpack),
										icon: PackageIcon,
										onPick: Message.ClickedExport(),
									},
								]),
						...(instance.launchBlocked
							? []
							: [
									{
										id: 'create-shortcut',
										label: intl.formatMessage(messages.createShortcut),
										icon: ExternalIcon,
										onPick: Message.ClickedCreateShortcut(),
									},
								]),
					],
					view: ({ button }) =>
						Tooltip(h, {
							key: 'more-tooltip',
							text: moreLabel,
							trigger: button(
								IconButton(h, { label: moreLabel, type: 'quiet', size: 'xl' }).children(
									MoreVerticalIcon(h),
								),
							),
						}),
				}),
			),
		],
	})
}

export const InstanceFrame = InstanceFrameNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LocalInstances.layer,
			Processes.layer,
			Launching.layer,
			WatchClientSettings.layer,
			RecentIcons.layer,
			SaveEditedIcon.layer,
			ChangeInstanceIcon.layer,
			CheckShare.layer,
			WatchAccounts.layer,
			AccountCores.layer,
			CoreServers.layer,
			GetProjectV3.layer,
			JumpServer.layer,
			JoinServerProject.layer,
			CreateShortcut.layer,
			RemoveInstance.layer,
			RepairInstance.layer,
			PlayInstance.layer,
			StopInstance.layer,
			UseInstanceFolder.layer,
			GoHome.layer,
		),
	),
)
