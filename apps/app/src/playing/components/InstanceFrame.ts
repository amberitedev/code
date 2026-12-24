import { serversOnCores } from '@amberite/client-runtime/instanceList'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { Crashes } from '@amberite/client-runtime/queries/playing/Crashes'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { ShareUpdatePreview } from '@amberite/client-runtime/queries/sharing'
import { CoreServers } from '@amberite/client-runtime/servers'
import { IconConfig, type Instance } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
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
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import { FileUrls } from '@rsfx/platform-tauri'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { instanceHistory, playShareId } from '../../sharing/history.ts'
import { isInstalling, isListed, isPlaying } from '../instance.ts'
import {
	type ActionFailed,
	DismissCrash,
	ChangeInstanceIcon,
	CreateShortcut,
	PlayInstance,
	RemoveInstance,
	RepairInstance,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { messages as libraryMessages } from '../libraryText.ts'
import { DuplicateInstanceModal } from './DuplicateInstanceModal.ts'
import { ExportModpackModal } from './ExportModpackModal.ts'
import { SettingsTab } from '../../settings/message.ts'
import { InstanceBanners } from '../../sharing/components/InstanceBanners.ts'
import { coresOf } from '../../sharing/linked-servers.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { instanceBadge, loaderItem, playedItems } from './instanceHeader.ts'
import { folderOption, iconOptions } from './instanceMenu.ts'
import {
	ClosedInstanceSettings,
	InstanceSettings,
	OpenedInstanceSettings,
} from '../openInstanceSettings.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'

const messages = defineMessages({
	contentTab: { id: 'app.instance.tab.content', defaultMessage: 'Content' },
	filesTab: { id: 'app.instance.tab.files', defaultMessage: 'Files' },
	screenshotsTab: { id: 'app.instance.tab.screenshots', defaultMessage: 'Screenshots' },
	worldsTab: { id: 'app.instance.tab.worlds', defaultMessage: 'Worlds' },
	logsTab: { id: 'app.instance.tab.logs', defaultMessage: 'Logs' },
	shareTab: { id: 'app.instance.tab.share', defaultMessage: 'Share' },
	historyTab: { id: 'app.instance.tab.history', defaultMessage: 'History' },
	instanceSettings: { id: 'instance.action.settings', defaultMessage: 'Instance settings' },
	moreActions: { id: 'instance.action.more-actions', defaultMessage: 'More actions' },
	instanceActions: { id: 'app.instance.actions-label', defaultMessage: 'Instance actions' },
	play: { id: 'app.instance.action.play', defaultMessage: 'Play' },
	stop: { id: 'app.instance.action.stop', defaultMessage: 'Stop' },
	edit: { id: 'app.instance.action.edit', defaultMessage: 'Edit' },
	repair: { id: 'instance.action.repair', defaultMessage: 'Repair' },
	lockedPlayTooltip: {
		id: 'instance.locked.play-tooltip',
		defaultMessage: 'This instance has been locked',
	},
	starting: { id: 'instance.action.starting', defaultMessage: 'Starting...' },
	stopping: { id: 'instance.action.stopping', defaultMessage: 'Stopping...' },
	instanceNotFound: { id: 'app.instance.not-found', defaultMessage: 'Instance not found' },
	crashed: { id: 'app.instance.crashed', defaultMessage: 'Minecraft crashed' },
	crashedBody: {
		id: 'app.instance.crashed.body',
		defaultMessage: 'The game closed with an error. Its log and crash report say why.',
	},
	viewLogs: { id: 'app.instance.crashed.view-logs', defaultMessage: 'View logs' },
	exportModpack: { id: 'app.instance.action.export-modpack', defaultMessage: 'Export modpack' },
	createShortcut: { id: 'app.instance.action.create-shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: {
		id: 'app.instance.action.shortcut-created',
		defaultMessage: 'Shortcut created',
	},
	deleteInstance: {
		id: 'instance.settings.tabs.general.delete',
		defaultMessage: 'Delete instance',
	},
	deleteDescription: {
		id: 'app.instance.delete.description',
		defaultMessage:
			'This permanently deletes {name} from your device, including its worlds, configs and content. It cannot be undone.',
	},
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
})

/** The tab of the instance page that a route shows. */
export const InstanceTab = Schema.Literals([
	'content',
	'files',
	'screenshots',
	'worlds',
	'logs',
	'share',
	'history',
])
export type InstanceTab = typeof InstanceTab.Type

const Message = UiSchema.TaggedEnum({
	ClickedPlay: {},
	ClickedStop: {},
	ClickedOpenSettings: {},
	/** Which header menu is open: the More button's, or the one a right-click opens. */
	ToggledMenu: { menu: Schema.NullOr(Schema.Literals(['more', 'context'])) },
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
	DeletedFromSettings: {},
	OpenedAppSettings: { tab: SettingsTab },
	DismissedCrash: {},
	ConfirmedDelete: {},
	CancelledDelete: {},
	ReviewedUpdate: {},
	ClosedUpdate: { updated: Schema.Boolean },
	ClosedMinecraftRequired: {},
	NeededMinecraftAccount: {},
	FailedPlay: { reason: Schema.String },
	FailedAction: { reason: Schema.String },
	ListedInstances: {},
	FinishedAction: {},
})
type Message = typeof Message.Type

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ActionFailed) => Message.FailedAction({ reason: error.reason }),
})

const play = (instanceId: string) =>
	PlayInstance.make({ instanceId, quickPlay: { _tag: 'None' } }).pipe(
		Command.match({
			onSuccess: () => Message.FinishedAction(),
			onFailure: (error) =>
				error._tag === 'MinecraftAccountRequired'
					? Message.NeededMinecraftAccount()
					: Message.FailedPlay({ reason: error.reason }),
		}),
	)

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
	}),
	model: Schema.Struct({
		minecraftRequired: Schema.Boolean,
		/** The share's update is open, on the way to playing or on its own. */
		updating: Schema.NullOr(Schema.Literals(['play', 'download'])),
		menu: Schema.NullOr(Schema.Literals(['more', 'context'])),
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
		crashes: { query: Crashes, args: () => ({}) },
		update: {
			query: ShareUpdatePreview,
			args: ({ props, queries }) =>
				findInstance(queries.instances, props.instanceId)?.sharedInstance?.role === 'member'
					? { instanceId: props.instanceId }
					: undefined,
		},
		// Only a Play instance needs them, to find its server for the History tab.
		cores: {
			query: AccountCores,
			args: ({ props, queries }) =>
				playShareId(
					AsyncResult.isSuccess(queries.instances)
						? queries.instances.value.find((each) => each.id === props.instanceId)
						: null,
				) === null
					? undefined
					: {},
		},
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
}).make({
	init: () => ({
		minecraftRequired: false,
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
		// A member plays with what the share has now. When that can't be read they play what they have.
		ClickedPlay: ($) => {
			const { update } = $.queries
			return AsyncResult.isSuccess(update) && update.value?.updateAvailable === true
				? $.evolve({ updating: 'play' })
				: $.run(play($.props.instanceId))
		},
		ReviewedUpdate: ($) => $.evolve({ updating: 'download' }),
		ClosedUpdate: ($, { updated }) => {
			const next = $.evolve({ updating: null })
			return updated && $.model.updating === 'play' ? next.run(play($.props.instanceId)) : next
		},
		ClickedStop: ($) => $.run(StopInstance.make({ instanceId: $.props.instanceId }).pipe(finished)),
		ClickedOpenSettings: ($) =>
			$.send(InstanceSettings, OpenedInstanceSettings({ section: 'general' })),
		ClosedSettings: ($) => $.send(InstanceSettings, ClosedInstanceSettings()),
		ClickedRepair: ($) =>
			$.run(RepairInstance.make({ instanceId: $.props.instanceId }).pipe(finished)),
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
			$.evolve({ duplicating: true, duplicateRun: $.model.duplicateRun + 1 }).send(
				InstanceSettings,
				ClosedInstanceSettings(),
			),
		ClosedDuplicate: ($) => $.evolve({ duplicating: false }),
		ClickedExport: ($) => $.evolve({ exporting: true, exportRun: $.model.exportRun + 1 }),
		ClosedExport: ($) => $.evolve({ exporting: false }),
		ClickedCreateShortcut: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			if (instance === undefined) return $.model
			return $.run(
				CreateShortcut.make({ instanceId: instance.id, instanceName: instance.name }).pipe(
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
		DeletedFromSettings: ($) =>
			$.evolve({ deleting: true }).send(InstanceSettings, ClosedInstanceSettings()),
		OpenedAppSettings: ($, { tab }) =>
			$.send(InstanceSettings, ClosedInstanceSettings()).emit(
				InstanceFrameEvents.OpenAppSettings({ tab }),
			),
		DismissedCrash: ($) =>
			$.run(DismissCrash.make({ instanceId: $.props.instanceId }).pipe(finished)),
		CancelledDelete: ($) => $.evolve({ deleting: false }),
		// The page goes Home once the instance leaves the list.
		ConfirmedDelete: ($) =>
			$.evolve({ deleting: false }).run(
				RemoveInstance.make({ instanceId: $.props.instanceId }).pipe(finished),
			),
		FinishedAction: ($) => $.model,
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedPlay: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotStart),
						text: reason,
						type: 'error',
					},
				}),
			),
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
	},
	subscriptions: ({ model }) =>
		model.menu === null
			? []
			: [
					HtmlSubscription.onDocument('keydown', ({ key }) =>
						key === 'Shift' ? Message.HeldShift({ held: true }) : undefined,
					),
					HtmlSubscription.onDocument('keyup', ({ key }) =>
						key === 'Shift' ? Message.HeldShift({ held: false }) : undefined,
					),
					HtmlSubscription.onWindow('blur', () => Message.HeldShift({ held: false })),
				],
	head: (h) => {
		const instance = findInstance(h.queries.instances, h.props.instanceId)
		return instance === undefined ? [] : [Head.title(instance.name)]
	},
	view: (h, model) => {
		const { intl, settings } = h.reads
		const instance = findInstance(h.queries.instances, h.props.instanceId)
		if (instance === undefined)
			return AsyncResult.isSuccess(h.queries.instances)
				? h.div.class('flex h-full items-center justify-center').children(
						EmptyState(h, {
							type: 'no-documents',
							heading: intl.formatMessage(messages.instanceNotFound),
						}),
					)
				: h.div.class('contents')
		const playing =
			AsyncResult.isSuccess(h.queries.processes) &&
			isPlaying(h.queries.processes.value, instance.id)
		const starting = isListed(h.queries.launching, instance.id) || h.isRunning(PlayInstance)
		const crash = AsyncResult.isSuccess(h.queries.crashes)
			? h.queries.crashes.value.find((each) => each.instanceId === instance.id)
			: undefined
		const id = instance.id
		const tabs = [
			{
				label: intl.formatMessage(messages.contentTab),
				href: AppRoute.InstanceContent.href({ params: { id } }),
				icon: BoxesIcon,
			},
			{
				label: intl.formatMessage(messages.filesTab),
				href: AppRoute.InstanceFiles.href({ params: { id } }),
				icon: FolderOpenIcon,
				shown: instance.visibleTabs.files,
			},
			{
				label: intl.formatMessage(messages.screenshotsTab),
				href: AppRoute.InstanceScreenshots.href({ params: { id } }),
				icon: ImageIcon,
				shown: instance.visibleTabs.screenshots,
			},
			{
				label: intl.formatMessage(messages.worldsTab),
				href: AppRoute.InstanceWorlds.href({ params: { id } }),
				icon: GlobeIcon,
				shown: instance.visibleTabs.worlds,
			},
			{
				label: intl.formatMessage(messages.logsTab),
				href: AppRoute.InstanceLogs.href({ params: { id } }),
				icon: TerminalSquareIcon,
			},
			{
				label: intl.formatMessage(messages.shareTab),
				href: AppRoute.InstanceShare.href({ params: { id } }),
				icon: UserPlusIcon,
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
		// The logs' console needs a bounded height, so only that tab's body scrolls.
		const fixed = h.props.tab === 'logs'
		const showPlayTime =
			AsyncResult.isSuccess(h.queries.settings) && h.queries.settings.value.showPlayTime
		return h.div.class(fixed && 'flex h-full flex-col').children(
			ActionMenu(h, {
				key: 'context',
				label: intl.formatMessage(messages.instanceActions),
				align: 'start',
				open: model.menu === 'context',
				onOpenChange: (open) => Message.ToggledMenu({ menu: open ? 'context' : null }),
				options: [
					...(playing
						? [
								{
									id: 'stop',
									label: intl.formatMessage(messages.stop),
									icon: StopCircleIcon,
									danger: true,
									onPick: Message.ClickedStop(),
								},
							]
						: instance.contentLocked
							? []
							: [
									{
										id: 'play',
										label: intl.formatMessage(messages.play),
										icon: PlayIcon,
										brand: true,
										onPick: Message.ClickedPlay(),
									},
								]),
					{
						id: 'edit',
						label: intl.formatMessage(messages.edit),
						icon: EditIcon,
						divided: playing || !instance.contentLocked,
						onPick: Message.ClickedOpenSettings(),
					},
					folderOption(intl, model.shift, (use) => Message.UsedFolder({ use })),
				],
				view: ({ context }) =>
					context(h.div)
						.class('p-6 pb-4', fixed && 'shrink-0')
						.children(header(h, intl, instance, { playing, starting, showPlayTime, model })),
			}),
			h.div.class('px-6', fixed && 'shrink-0').children(
				h.div.class('pb-4').children(NavTabs(h, { props: { links: tabs, route: h.props.path } })),
				crash !== undefined &&
					Admonition(h, {
						type: 'critical',
						header: intl.formatMessage(messages.crashed),
						body: intl.formatMessage(messages.crashedBody),
						timestamp: DateTime.toEpochMillis(crash.at),
						dismissible: true,
						onDismiss: Message.DismissedCrash(),
						actions: [
							ButtonLink(h, {
								href: AppRoute.InstanceLogs.href({ params: { id } }),
							}).children(TerminalSquareIcon(h), intl.formatMessage(messages.viewLogs)),
						],
					}).class('mb-4'),
				InstanceBanners(h, {
					key: 'banners',
					props: { instance },
					onEmit: {
						ReviewUpdate: () => Message.ReviewedUpdate(),
						Delete: () => Message.ClickedDelete(),
					},
				}),
			),
			h.div.class('px-6 pb-6', fixed && 'min-h-0 flex-1 overflow-y-auto').children(h.slots.default),
			model.updating !== null &&
				UpdateModal(h, {
					key: 'update',
					props: { instanceId: instance.id },
					onEmit: { Closed: ({ updated }) => Message.ClosedUpdate({ updated }) },
				}),
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			InstanceSettingsModal(h, {
				key: `settings:${settings.run}`,
				props: { open: settings.open, section: settings.section, instance },
				onEmit: {
					Closed: () => Message.ClosedSettings(),
					Duplicate: () => Message.ClickedDuplicate(),
					Delete: () => Message.DeletedFromSettings(),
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
			ConfirmModal(h, {
				key: 'delete',
				props: {
					open: model.deleting,
					title: intl.formatMessage(messages.deleteInstance),
					description: intl.formatMessage(messages.deleteDescription, { name: instance.name }),
					proceedLabel: intl.formatMessage(messages.deleteInstance),
					danger: true,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDelete(),
					Hide: () => Message.CancelledDelete(),
					AfterHide: () => undefined,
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

/** The header: icon, name, badges, what the instance runs and when it last ran, and actions. */
const header = (
	h: Html.H<Message>,
	intl: VIntl,
	instance: Instance,
	{
		playing,
		starting,
		showPlayTime,
		model,
	}: {
		readonly playing: boolean
		readonly starting: boolean
		readonly showPlayTime: boolean
		readonly model: {
			readonly menu: 'more' | 'context' | null
			readonly iconMenu: boolean
			readonly shift: boolean
		}
	},
) => {
	const stopping = h.isRunning(StopInstance)
	const playButton = playing
		? Button(h, { type: 'colored', color: 'red', size: 'xl', disabled: stopping })
				.on('click', Message.ClickedStop())
				.children(
					StopCircleIcon(h),
					intl.formatMessage(stopping ? messages.stopping : commonMessages.stopButton),
				)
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
							disabled: h.isRunning(RepairInstance),
						})
							.on('click', Message.ClickedRepair())
							.children(DownloadIcon(h), intl.formatMessage(messages.repair))
					: starting
						? Button(h, { type: 'colored', color: 'brand', size: 'xl', disabled: true }).children(
								intl.formatMessage(messages.starting),
							)
						: Button(h, { type: 'colored', color: 'brand', size: 'xl' })
								.on('click', Message.ClickedPlay())
								.children(PlayIcon(h), intl.formatMessage(commonMessages.playButton))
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
				loaderItem(h, intl, instance),
				playedItems(h, intl, instance, { showPlayTime }),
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
								h.button
									.attrs({ type: 'button', 'aria-label': moreLabel })
									.class(
										'btn-wrapper btn-quiet btn-size-xl flex size-12 cursor-pointer items-center justify-center rounded-xl border-none bg-transparent text-primary hover:bg-button-bg aria-expanded:bg-button-bg',
									),
							).children(MoreVerticalIcon(h).class('size-6')),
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
			Crashes.layer,
			ShareUpdatePreview.layer,
			AccountCores.layer,
			CoreServers.layer,
			DismissCrash.layer,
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
