import { Crashes } from '@amberite/client-runtime/queries/playing/Crashes'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID } from '@amberite/contracts/playing'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { PageHeaderActions } from '@amberite/ui/components/base/page-header/page-header-actions'
import { PageHeaderBadgeItem } from '@amberite/ui/components/base/page-header/page-header-badge-item'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { formatRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import StarIcon from '@modrinth/assets/icons/star.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import TimerIcon from '@modrinth/assets/icons/timer.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnknownIcon from '@modrinth/assets/icons/unknown.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import { FileUrls } from '@rsfx/platform-tauri'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import {
	isInstalling,
	isListed,
	isPlaying,
	loaderLabel,
	playtimeLabel,
	timePlayed,
} from '../instance.ts'
import {
	type ActionFailed,
	DismissCrash,
	CreateShortcut,
	DuplicateInstance,
	PlayInstance,
	RemoveInstance,
	RepairInstance,
	SetInstanceGroups,
	SetInstanceHidden,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { ExportModpackModal } from './ExportModpackModal.ts'
import { SettingsTab } from '../../settings/message.ts'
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
	neverPlayed: { id: 'instance.playtime.never-played', defaultMessage: 'Never played' },
	lastPlayed: { id: 'instance.last-played', defaultMessage: 'Last played' },
	openFolder: { id: 'instance.action.open-folder', defaultMessage: 'Open folder' },
	copyPath: { id: 'app.instance.action.copy-path', defaultMessage: 'Copy path' },
	repair: { id: 'instance.action.repair', defaultMessage: 'Repair' },
	lockedPlayTooltip: {
		id: 'instance.locked.play-tooltip',
		defaultMessage: 'This instance has been locked',
	},
	starting: { id: 'instance.action.starting', defaultMessage: 'Starting...' },
	stopping: { id: 'instance.action.stopping', defaultMessage: 'Stopping...' },
	sharedInstanceTooltip: {
		id: 'instance.shared-instance.tooltip',
		defaultMessage: "This instance's content is being managed by someone else.",
	},
	sharedInstanceOwnerTooltip: {
		id: 'instance.shared-instance.owner-tooltip',
		defaultMessage: "This instance's content is being shared to other users.",
	},
	showInLibrary: { id: 'app.library.instance.show-in-library', defaultMessage: 'Show in library' },
	hideFromLibrary: {
		id: 'app.library.instance.hide-from-library',
		defaultMessage: 'Hide from library',
	},
	instanceNotFound: { id: 'app.instance.not-found', defaultMessage: 'Instance not found' },
	crashed: { id: 'app.instance.crashed', defaultMessage: 'Minecraft crashed' },
	crashedBody: {
		id: 'app.instance.crashed.body',
		defaultMessage: 'The game closed with an error. Its log and crash report say why.',
	},
	viewLogs: { id: 'app.instance.crashed.view-logs', defaultMessage: 'View logs' },
	addToFavorites: {
		id: 'app.library.instance.action.add-to-favorites',
		defaultMessage: 'Add to favorites',
	},
	removeFromFavorites: {
		id: 'app.library.instance.action.remove-from-favorites',
		defaultMessage: 'Remove from favorites',
	},
	duplicate: { id: 'app.library.instance.action.duplicate', defaultMessage: 'Duplicate instance' },
	exportModpack: { id: 'app.instance.action.export-modpack', defaultMessage: 'Export modpack' },
	createShortcut: { id: 'app.instance.action.create-shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: {
		id: 'app.instance.action.shortcut-created',
		defaultMessage: 'Shortcut created',
	},
	duplicated: { id: 'app.instance.duplicated', defaultMessage: 'Copying {name}' },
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
	ClosedSettings: {},
	ClickedRepair: {},
	ClickedOpenFolder: {},
	ClickedCopyPath: {},
	ClickedToggleHidden: {},
	ClickedToggleFavorite: {},
	ClickedDuplicate: {},
	Duplicated: { name: Schema.String },
	ClickedExport: {},
	ClosedExport: {},
	ClickedCreateShortcut: {},
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	ClickedDelete: {},
	DeletedFromSettings: {},
	OpenedAppSettings: { tab: SettingsTab },
	DismissedCrash: {},
	ConfirmedDelete: {},
	CancelledDelete: {},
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

export const InstanceFrameEvents = UiSchema.TaggedEnum({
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
		deleting: Schema.Boolean,
		settingsOpen: Schema.Boolean,
		/** Counts each opening, so the settings start from the instance each time. */
		settingsRun: Schema.Number,
		exporting: Schema.Boolean,
		/** Counts each export, so the modal starts from the instance each time. */
		exportRun: Schema.Number,
		/** Whether a list had the instance yet. One just made can open before the list catches up. */
		listed: Schema.Boolean,
	}),
	message: Message,
	events: InstanceFrameEvents,
	slots: ['default'],
	reads: { intl: I18n },
	queries: {
		instances: {
			query: LocalInstances,
			args: () => ({}),
			onChange: (result) => (AsyncResult.isSuccess(result) ? Message.ListedInstances() : undefined),
		},
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
		groups: { query: InstanceGroups, args: () => ({}) },
		crashes: { query: Crashes, args: () => ({}) },
	},
}).make({
	init: () => ({
		minecraftRequired: false,
		deleting: false,
		settingsOpen: false,
		settingsRun: 0,
		exporting: false,
		exportRun: 0,
		listed: false,
	}),
	update: {
		ClickedPlay: ($) =>
			$.run(
				PlayInstance.make({ instanceId: $.props.instanceId, quickPlay: { _tag: 'None' } }).pipe(
					Command.match({
						onSuccess: () => Message.FinishedAction(),
						onFailure: (error) =>
							error._tag === 'MinecraftAccountRequired'
								? Message.NeededMinecraftAccount()
								: Message.FailedPlay({ reason: error.reason }),
					}),
				),
			),
		ClickedStop: ($) => $.run(StopInstance.make({ instanceId: $.props.instanceId }).pipe(finished)),
		ClickedOpenSettings: ($) =>
			$.evolve({ settingsOpen: true, settingsRun: $.model.settingsRun + 1 }),
		ClosedSettings: ($) => $.evolve({ settingsOpen: false }),
		ClickedRepair: ($) =>
			$.run(RepairInstance.make({ instanceId: $.props.instanceId }).pipe(finished)),
		ClickedOpenFolder: ($) =>
			$.run(UseInstanceFolder.make({ instanceId: $.props.instanceId, use: 'open' }).pipe(finished)),
		ClickedCopyPath: ($) =>
			$.run(UseInstanceFolder.make({ instanceId: $.props.instanceId, use: 'copy' }).pipe(finished)),
		ClickedToggleHidden: ($) =>
			$.run(
				SetInstanceHidden.make({
					instanceId: $.props.instanceId,
					hidden: !isListed($.queries.hidden, $.props.instanceId),
				}).pipe(finished),
			),
		ClickedToggleFavorite: ($) => {
			const groupIds = groupsOf($.queries.groups, $.props.instanceId)
			return $.run(
				SetInstanceGroups.make({
					instanceId: $.props.instanceId,
					groupIds: groupIds.includes(FAVORITES_GROUP_ID)
						? groupIds.filter((id) => id !== FAVORITES_GROUP_ID)
						: [...groupIds, FAVORITES_GROUP_ID],
				}).pipe(finished),
			)
		},
		ClickedDuplicate: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			if (instance === undefined) return $.model
			return $.run(
				DuplicateInstance.make({ instanceId: instance.id, name: instance.name }).pipe(
					Command.match({
						onSuccess: () => Message.Duplicated({ name: instance.name }),
						onFailure: (error) => Message.FailedAction({ reason: error.reason }),
					}),
				),
			)
		},
		Duplicated: ($, { name }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.duplicated, { name }),
						type: 'success',
						autoCloseMs: 4000,
					},
				}),
			),
		ClickedExport: ($) => $.evolve({ exporting: true, exportRun: $.model.exportRun + 1 }),
		ClosedExport: ($) => $.evolve({ exporting: false }),
		ClickedCreateShortcut: ($) => {
			const instance = findInstance($.queries.instances, $.props.instanceId)
			if (instance === undefined) return $.model
			return $.run(
				CreateShortcut.make({ instanceId: instance.id, instanceName: instance.name }).pipe(
					Command.match({
						onSuccess: (path) => Message.CreatedShortcut({ path }),
						onFailure: (error) => Message.FailedAction({ reason: error.reason }),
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
								text: path,
								type: 'success',
								autoCloseMs: 4000,
							},
						}),
					),
		ClickedDelete: ($) => $.evolve({ deleting: true }),
		DeletedFromSettings: ($) => $.evolve({ settingsOpen: false, deleting: true }),
		OpenedAppSettings: ($, { tab }) =>
			$.evolve({ settingsOpen: false }).emit(InstanceFrameEvents.OpenAppSettings({ tab })),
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
	head: (h) => {
		const instance = findInstance(h.queries.instances, h.props.instanceId)
		return instance === undefined ? [] : [Head.title(instance.name)]
	},
	view: (h, model) => {
		const intl = h.reads.intl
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
		const hidden = isListed(h.queries.hidden, instance.id)
		const starting = isListed(h.queries.launching, instance.id) || h.isRunning(PlayInstance)
		const favorite = groupsOf(h.queries.groups, instance.id).includes(FAVORITES_GROUP_ID)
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
				// PORT: Servers also shows it on the Play instance of a server the user owns.
				shown: !instance.quarantined && instance.sharedInstance?.role === 'owner',
			},
		]
		// The logs' console needs a bounded height, so only that tab's body scrolls.
		const fixed = h.props.tab === 'logs'
		return h.div.class(fixed && 'flex h-full flex-col').children(
			h.div.class('p-6 pr-2 pb-4', fixed && 'shrink-0').children(
				header(h, intl, instance, { playing, starting, hidden, favorite }),
				crash !== undefined &&
					Admonition(h, {
						type: 'critical',
						header: intl.formatMessage(messages.crashed),
						body: intl.formatMessage(messages.crashedBody),
						timestamp: DateTime.toEpochMillis(crash.at),
						dismissible: true,
						onDismiss: Message.DismissedCrash(),
						actions: [
							ButtonLink(h, { href: AppRoute.InstanceLogs.href({ params: { id } }) }).children(
								TerminalSquareIcon(h),
								intl.formatMessage(messages.viewLogs),
							),
						],
					}).class('mt-4'),
			),
			h.div
				.class('px-6', fixed && 'shrink-0')
				.children(NavTabs(h, { props: { links: tabs, route: h.props.path } })),
			h.div.class('p-6 pt-4', fixed && 'min-h-0 flex-1 overflow-y-auto').children(h.slots.default),
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			InstanceSettingsModal(h, {
				key: `settings:${model.settingsRun}`,
				props: { open: model.settingsOpen, instance },
				onEmit: {
					Closed: () => Message.ClosedSettings(),
					Duplicate: () => Message.ClickedDuplicate(),
					Delete: () => Message.DeletedFromSettings(),
					OpenAppSettings: ({ tab }) => Message.OpenedAppSettings({ tab }),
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

const groupsOf = (
	result: AsyncResult.AsyncResult<
		{ readonly memberships: Record<string, ReadonlyArray<string>> },
		never
	>,
	id: string,
) => (AsyncResult.isSuccess(result) ? (result.value.memberships[id] ?? []) : [])

const menuItem = (
	h: Html.H<Message>,
	{
		icon,
		label,
		onClick,
	}: { readonly icon: typeof PlayIcon; readonly label: string; readonly onClick: Message },
) =>
	h.button
		.key(label)
		.attrs({ type: 'button', role: 'menuitem' })
		.class(
			'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-button-bg hover:text-contrast',
		)
		.on('click', onClick)
		.children(icon(h).class('size-5'), label)

const menuDivider = (h: Html.H<Message>, key: string) =>
	h.hr.key(key).class('my-1 border-0 border-t border-solid border-divider')

/** The header: icon, name, badges, what the instance runs and when it last ran, and actions. */
const header = (
	h: Html.H<Message>,
	intl: VIntl,
	instance: Instance,
	{
		playing,
		starting,
		hidden,
		favorite,
	}: {
		readonly playing: boolean
		readonly starting: boolean
		readonly hidden: boolean
		readonly favorite: boolean
	},
) => {
	const playtime = playtimeLabel(timePlayed(instance))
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
		badges: [
			instance.launchBlocked
				? PageHeaderBadgeItem(h, {
						icon: LockIcon,
						ariaLabel: 'Locked instance information',
						class: '!border-orange !bg-highlight-orange !text-orange',
						children: ['Locked'],
					})
				: instance.sharedInstance !== null &&
					!instance.quarantined &&
					PageHeaderBadgeItem(h, {
						key: 'shared',
						class: '!border-blue !bg-highlight-blue !text-blue',
						tooltip: intl.formatMessage(
							instance.sharedInstance.role === 'owner'
								? messages.sharedInstanceOwnerTooltip
								: messages.sharedInstanceTooltip,
						),
						ariaLabel: 'Shared instance information',
						children: [
							'Shared',
							UnknownIcon(h)
								.class('block size-4 shrink-0 text-current')
								.attr('aria-hidden', 'true'),
						],
					}),
		],
		metadata: [
			PageHeaderMetadata(h).children(
				PageHeaderMetadataItem(h, {
					key: 'loader',
					icon: getLoaderIcon(instance.loader),
					tooltip: 'Mod loader and Minecraft version',
					children: [loaderLabel(instance)],
				}),
				playtime !== undefined &&
					PageHeaderMetadataItem(h, {
						key: 'playtime',
						icon: TimerIcon,
						tooltip: 'Total playtime',
						children: [playtime],
					}),
				PageHeaderMetadataItem(h, {
					key: 'last-played',
					icon: ClockIcon,
					tooltip: intl.formatMessage(messages.lastPlayed),
					children: [
						instance.lastPlayed === null
							? intl.formatMessage(messages.neverPlayed)
							: formatRelativeTime(
									instance.lastPlayed.epochMilliseconds,
									new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' }),
								),
					],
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
				FloatingMenu(h, {
					key: 'more',
					props: {
						label: moreLabel,
						align: 'end',
						closeOnClick: true,
						class:
							'btn-wrapper btn-quiet btn-size-xl flex size-12 cursor-pointer items-center justify-center rounded-full border-none bg-transparent text-primary hover:bg-button-bg',
					},
					slots: {
						default: MoreVerticalIcon(h).class('size-6'),
						popper: h.div
							.attr('role', 'menu')
							.class('flex min-w-48 flex-col p-1')
							.children(
								menuItem(h, {
									icon: StarIcon,
									label: intl.formatMessage(
										favorite ? messages.removeFromFavorites : messages.addToFavorites,
									),
									onClick: Message.ClickedToggleFavorite(),
								}),
								menuItem(h, {
									icon: FolderOpenIcon,
									label: intl.formatMessage(messages.openFolder),
									onClick: Message.ClickedOpenFolder(),
								}),
								menuItem(h, {
									icon: ClipboardCopyIcon,
									label: intl.formatMessage(messages.copyPath),
									onClick: Message.ClickedCopyPath(),
								}),
								menuItem(
									h,
									hidden
										? {
												icon: EyeIcon,
												label: intl.formatMessage(messages.showInLibrary),
												onClick: Message.ClickedToggleHidden(),
											}
										: {
												icon: EyeOffIcon,
												label: intl.formatMessage(messages.hideFromLibrary),
												onClick: Message.ClickedToggleHidden(),
											},
								),
								instance.installStage === 'installed' &&
									!instance.quarantined &&
									menuItem(h, {
										icon: ClipboardCopyIcon,
										label: intl.formatMessage(messages.duplicate),
										onClick: Message.ClickedDuplicate(),
									}),
								instance.installStage === 'installed' &&
									menuItem(h, {
										icon: PackageIcon,
										label: intl.formatMessage(messages.exportModpack),
										onClick: Message.ClickedExport(),
									}),
								menuItem(h, {
									icon: ExternalIcon,
									label: intl.formatMessage(messages.createShortcut),
									onClick: Message.ClickedCreateShortcut(),
								}),
								menuDivider(h, 'divider'),
								h.button
									.key('delete')
									.attrs({ type: 'button', role: 'menuitem' })
									.class(
										'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-red hover:bg-highlight-red',
									)
									.on('click', Message.ClickedDelete())
									.children(
										TrashIcon(h).class('size-5'),
										intl.formatMessage(messages.deleteInstance),
									),
							),
					},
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
			HiddenInstances.layer,
			InstanceGroups.layer,
			Crashes.layer,
			DismissCrash.layer,
			SetInstanceGroups.layer,
			DuplicateInstance.layer,
			CreateShortcut.layer,
			RemoveInstance.layer,
			RepairInstance.layer,
			PlayInstance.layer,
			StopInstance.layer,
			UseInstanceFolder.layer,
			SetInstanceHidden.layer,
			GoHome.layer,
		),
	),
)
