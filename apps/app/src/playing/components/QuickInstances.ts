import './QuickInstances.css'

import { Desktop } from '@amberite/client-runtime/desktop'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { ClientSettings } from '@amberite/client-runtime/queries/settings/ClientSettings'
import { CoreServers } from '@amberite/client-runtime/servers'
import { IconConfig, type Instance } from '@amberite/contracts/engine'
import { QUICK_INSTANCES_MAX } from '@amberite/contracts/settings'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { ActionMenu, OpenMenusOnShiftEnter } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { Transition, TransitionGroup } from '@amberite/ui/transition'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { NavButton } from '../../shell/nav-button.ts'
import { OpenedSettings, Settings } from '../../shell/open-settings.ts'
import { SettingsTab } from '../../settings/message.ts'
import { coresOf, instanceHref, serversOf } from '../../sharing/linked-servers.ts'
import {
	ActionFailed,
	ChangeInstanceIcon,
	CreateShortcut,
	PlayInstance,
	RemoveInstance,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { byRecentlyPlayed, isInstalling } from '../instance.ts'
import { messages as actionMessages } from '../libraryText.ts'
import { DeleteInstanceModal } from './DeleteInstanceModal.ts'
import { DuplicateInstanceModal } from './DuplicateInstanceModal.ts'
import { GoHome } from './InstanceFrame.ts'
import { folderOption, iconOptions } from './instanceMenu.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'
import { LaunchErrorModal } from './LaunchErrorModal.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'
import { stopOf } from '../stop.ts'

const messages = defineMessages({
	title: { id: 'app.quick-instance-switcher.title', defaultMessage: 'Recent instances' },
	dragTooltip: { id: 'app.quick-instance-switcher.drag-tooltip', defaultMessage: 'Drag to resize' },
	dragShowTooltip: {
		id: 'app.quick-instance-switcher.drag-show-tooltip',
		defaultMessage: 'Drag to show recent instances',
	},
	instanceActions: {
		id: 'app.quick-instance-switcher.actions.label',
		defaultMessage: 'Instance actions',
	},
})

/** A rail button is 3rem tall, with 0.25rem between buttons. */
const ITEM_REM = 3.25

const remPx = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize)

/**
 * How many rail buttons fit in the element's parent beside its siblings, each time the parent's
 * height changes. The parent spaces its children 0.25rem apart.
 */
export const MeasureRoom = Mount.makeStream('MeasureRailRoom', {}, (node: HTMLElement) =>
	Stream.callback<number>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const parent = node.parentElement ?? node
				const observer = new ResizeObserver(() => {
					const rem = remPx()
					const siblings = Array.from(parent.children)
						.filter((child): child is HTMLElement => child !== node && child instanceof HTMLElement)
						.reduce((sum, child) => sum + child.offsetHeight + rem / 4, 0)
					// The dividers above and below the instances take 1rem and one or two lines of a pixel, an
					// eighth of a rem apart, with a gap.
					const dividers = 2 * rem + 3 + rem / 8
					const room = parent.clientHeight - siblings - dividers - rem / 2
					Queue.offerUnsafe(queue, Math.max(0, Math.floor(room / (ITEM_REM * rem))))
				})
				observer.observe(parent)
				return observer
			}),
			(observer) => Effect.sync(() => observer.disconnect()),
		),
	),
)

/** A drag of a divider, in steps of `stepRem` from where it started: null when it ends. */
export const DragDivider = Mount.makeStream(
	'DragDivider',
	{ args: { stepRem: Schema.Number } },
	(node: HTMLElement, { stepRem }) =>
		Stream.callback<number | null>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					let start: { readonly y: number; readonly pointerId: number } | null = null
					const end = (event: PointerEvent) => {
						if (start?.pointerId !== event.pointerId) return
						start = null
						if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId)
						document.body.classList.remove('quick-instance-dragging')
						Queue.offerUnsafe(queue, null)
					}
					const down = (event: PointerEvent) => {
						if (event.button !== 0) return
						event.preventDefault()
						start = { y: event.clientY, pointerId: event.pointerId }
						node.setPointerCapture(event.pointerId)
						document.body.classList.add('quick-instance-dragging')
						Queue.offerUnsafe(queue, 0)
					}
					const move = (event: PointerEvent) => {
						if (start?.pointerId !== event.pointerId) return
						Queue.offerUnsafe(queue, Math.round((event.clientY - start.y) / (stepRem * remPx())))
					}
					node.addEventListener('pointerdown', down)
					node.addEventListener('pointermove', move)
					node.addEventListener('pointerup', end)
					node.addEventListener('pointercancel', end)
					return () => {
						node.removeEventListener('pointerdown', down)
						node.removeEventListener('pointermove', move)
						node.removeEventListener('pointerup', end)
						node.removeEventListener('pointercancel', end)
						document.body.classList.remove('quick-instance-dragging')
					}
				}),
				(cleanup) => Effect.sync(cleanup),
			),
		).pipe(Stream.changes),
)

const Message = UiSchema.TaggedEnum({
	MeasuredRoom: { fits: Schema.Number },
	Dragged: { steps: Schema.NullOr(Schema.Number) },
	Nudged: { by: Schema.Number },
	ClearedOverdrag: {},
	ToggledMenu: { instanceId: Schema.String, open: Schema.Boolean },
	ClickedPlay: { instanceId: Schema.String },
	ClickedStop: { instanceId: Schema.String, force: Schema.Boolean },
	ClickedFolder: { instanceId: Schema.String, use: Schema.Literals(['open', 'copy']) },
	HeldShift: { held: Schema.Boolean },
	ToggledIconMenu: { open: Schema.Boolean },
	ClickedIcon: { instanceId: Schema.String, change: Schema.Literals(['pick', 'remove']) },
	ClickedEditIcon: { instanceId: Schema.String },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClosedIconEditor: {},
	ClickedDuplicate: { instanceId: Schema.String },
	ClosedDuplicate: {},
	ClickedCreateShortcut: { instanceId: Schema.String },
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	ClickedSettings: { instanceId: Schema.String },
	ClosedSettings: {},
	OpenedAppSettings: { tab: SettingsTab },
	ClickedDelete: { instanceId: Schema.String },
	CancelledDelete: {},
	ConfirmedDelete: {},
	Deleted: { instanceId: Schema.String },
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
	Failed: { title: Schema.String, reason: Schema.String },
	Finished: {},
})

/** Keeps how many recent instances the rail shows, read fresh so no other change is lost. */
export class SaveQuickInstanceCount extends Command.Service<SaveQuickInstanceCount>()(
	'playing/SaveQuickInstanceCount',
	{ args: { count: Schema.Number }, success: Message, mode: 'switch' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ count }) =>
					Effect.flatMap(desktop.GetClientSettings(), (settings) =>
						desktop.SetClientSettings({ settings: { ...settings, quickInstanceCount: count } }),
					).pipe(
						Effect.match({
							onSuccess: () => Message.Finished(),
							onFailure: (error) =>
								Message.Failed({ title: 'Could not save settings', reason: error.message }),
						}),
					),
		),
	)
}

// Flashes the divider red for a moment when a drag or a key goes past either end.
const ClearOverdrag = Command.make('ClearRailOverdrag', { mode: 'switch' }, () =>
	Effect.sleep('500 millis').pipe(Effect.as(Message.ClearedOverdrag())),
)

const Model = Schema.Struct({
	fits: Schema.Number,
	/** While the divider is dragged: how many showed when it started, and how many show now. */
	drag: Schema.NullOr(
		Schema.Struct({
			from: Schema.Number,
			shown: Schema.Number,
			/** The pointer is past either end. */
			past: Schema.Boolean,
		}),
	),
	/** How many a drag that ended left showing, until the settings say so too. */
	saving: Schema.NullOr(Schema.Number),
	overdrag: Schema.Boolean,
	menu: Schema.NullOr(Schema.String),
	iconMenu: Schema.Boolean,
	/** Shift is held while a menu is open. */
	shift: Schema.Boolean,
	/** The instance a dialog is about, and which one. It stays while the dialog closes. */
	dialog: Schema.NullOr(
		Schema.Struct({
			kind: Schema.Literals(['icon', 'duplicate', 'delete']),
			instanceId: Schema.String,
			open: Schema.Boolean,
			run: Schema.Number,
		}),
	),
	/** The instance whose settings show, under a dialog they opened. */
	configuring: Schema.NullOr(
		Schema.Struct({ instanceId: Schema.String, open: Schema.Boolean, run: Schema.Number }),
	),
	minecraftRequired: Schema.Boolean,
	launchFailure: Schema.NullOr(ActionFailed),
})

/**
 * The nav rail's recent instances, most recently played first: as many as the user picked by
 * dragging the divider below them, or in Features settings, and as fit above the new instance
 * button. Each opens its instance, and its right click menu holds the instance's actions.
 */
export const QuickInstancesNoDeps = Html.component({
	name: 'QuickInstances',
	props: Schema.Struct({
		/** The instance whose page shows, or a server inside it. */
		activeId: Schema.NullOr(Schema.String),
		/** The instance or server that content is being added to, whose instance is lit as the page above. */
		browsedId: Schema.optional(Schema.NullOr(Schema.String)),
	}),
	model: Model,
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
		settings: { query: ClientSettings, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
		recentIcons: {
			query: RecentIcons,
			args: ({ model }) => (model.dialog?.kind === 'icon' ? {} : undefined),
		},
	},
}).make({
	init: () => ({
		fits: 0,
		drag: null,
		saving: null,
		overdrag: false,
		menu: null,
		iconMenu: false,
		shift: false,
		dialog: null,
		configuring: null,
		minecraftRequired: false,
		launchFailure: null,
	}),
	update: ($, message) => {
		const recent = recentInstances($.queries)
		// The most the rail can show, and how many it shows.
		const room = Math.min($.model.fits, recent.length, QUICK_INSTANCES_MAX)
		const shown = Math.min($.model.saving ?? savedCount($.queries), room)
		const clamp = (target: number) => Math.max(0, Math.min(target, room))
		const errorTitle = $.reads.intl.formatMessage(commonMessages.errorNotificationTitle)
		const failed = Command.match({
			onSuccess: () => Message.Finished(),
			onFailure: (error: { readonly reason: string }) =>
				Message.Failed({ title: errorTitle, reason: error.reason }),
		})
		const openDialog = (kind: 'icon' | 'duplicate' | 'delete', instanceId: string) =>
			$.evolve({
				menu: null,
				iconMenu: false,
				dialog: { kind, instanceId, open: true, run: ($.model.dialog?.run ?? 0) + 1 },
			})
		const closeDialog = () =>
			$.evolve({ dialog: $.model.dialog && { ...$.model.dialog, open: false } })
		const closeSettings = () =>
			$.evolve({ configuring: $.model.configuring && { ...$.model.configuring, open: false } })
		const inform = (title: string, type: 'info' | 'success') =>
			$.send(Notifications, NotificationChange.Added({ notification: { title, type } }))
		const nameOf = (instanceId: string) => recent.find(({ id }) => id === instanceId)?.name ?? ''
		switch (message._tag) {
			case 'MeasuredRoom':
				return $.evolve({ fits: message.fits })
			case 'Dragged': {
				const { drag } = $.model
				if (message.steps === null)
					return drag === null
						? $.model
						: $.evolve({ drag: null, overdrag: false, saving: drag.shown }).run(
								SaveQuickInstanceCount.make({ count: saved(drag.shown, room) }),
							)
				if (room === 0) return $.model
				const from = drag?.from ?? shown
				const target = from + message.steps
				const past = target < 0 || target > $.model.fits
				const next = $.evolve({ drag: { from, shown: clamp(target), past } })
				// Only going past an end flashes, not staying there.
				return past && drag?.past !== true
					? next.evolve({ overdrag: true }).run(ClearOverdrag.make())
					: next
			}
			case 'Nudged': {
				if (room === 0) return $.model
				const target = shown + message.by
				const next =
					clamp(target) === shown
						? $
						: $.run(SaveQuickInstanceCount.make({ count: saved(clamp(target), room) }))
				return target === clamp(target)
					? next
					: next.evolve({ overdrag: true }).run(ClearOverdrag.make())
			}
			case 'ClearedOverdrag':
				return $.evolve({ overdrag: false })
			case 'ToggledMenu':
				return $.evolve({
					iconMenu: false,
					shift: false,
					menu: message.open
						? message.instanceId
						: $.model.menu === message.instanceId
							? null
							: $.model.menu,
				})
			case 'ClickedPlay':
				return $.evolve({ menu: null }).run(
					PlayInstance.make({ instanceId: message.instanceId, quickPlay: { _tag: 'None' } }).pipe(
						Command.match({
							onSuccess: () => Message.Finished(),
							onFailure: (error) =>
								error._tag === 'MinecraftAccountRequired'
									? Message.NeededMinecraftAccount()
									: Message.FailedPlay({ failure: error }),
						}),
					),
				)
			case 'ClickedStop':
				return $.evolve({ menu: null }).run(
					StopInstance.make({ instanceId: message.instanceId, force: message.force }).pipe(failed),
				)
			case 'HeldShift':
				return $.evolve({ shift: message.held })
			case 'ClickedFolder':
				return $.evolve({ menu: null }).run(
					UseInstanceFolder.make({ instanceId: message.instanceId, use: message.use }).pipe(failed),
				)
			case 'ToggledIconMenu':
				return $.evolve({ iconMenu: message.open })
			case 'ClickedIcon':
				return $.evolve({ menu: null, iconMenu: false }).run(
					ChangeInstanceIcon.make({ instanceId: message.instanceId, change: message.change }).pipe(
						failed,
					),
				)
			case 'ClickedEditIcon':
				return openDialog('icon', message.instanceId)
			case 'SavedIcon':
				return $.model.dialog === null
					? $.model
					: $.run(
							SaveEditedIcon.make({
								instanceId: $.model.dialog.instanceId,
								config: message.config,
								symbolAsset: message.symbolAsset,
							}).pipe(
								Command.match({
									onSuccess: () => Message.ClosedIconEditor(),
									onFailure: ({ reason }) => Message.Failed({ title: errorTitle, reason }),
								}),
							),
						)
			case 'ClickedDuplicate':
				return openDialog('duplicate', message.instanceId)
			case 'ClickedCreateShortcut':
				return $.evolve({ menu: null }).run(
					CreateShortcut.make({
						instanceId: message.instanceId,
						name: nameOf(message.instanceId),
					}).pipe(
						Command.match({
							onSuccess: (path) => Message.CreatedShortcut({ path }),
							onFailure: ({ reason }) =>
								Message.Failed({
									title: $.reads.intl.formatMessage(actionMessages.shortcutFailed),
									reason,
								}),
						}),
					),
				)
			case 'CreatedShortcut':
				return message.path === null
					? $.model
					: inform($.reads.intl.formatMessage(actionMessages.shortcutCreated), 'success')
			case 'ClickedSettings':
				return $.evolve({
					menu: null,
					iconMenu: false,
					configuring: {
						instanceId: message.instanceId,
						open: true,
						run: ($.model.configuring?.run ?? 0) + 1,
					},
				})
			case 'OpenedAppSettings':
				return closeSettings().send(Settings, OpenedSettings({ tab: message.tab }))
			case 'ClickedDelete':
				return openDialog('delete', message.instanceId)
			case 'ClosedSettings':
				return closeSettings()
			case 'ClosedIconEditor':
			case 'ClosedDuplicate':
			case 'CancelledDelete':
				return closeDialog()
			case 'ConfirmedDelete': {
				const instanceId = $.model.dialog?.instanceId
				return instanceId === undefined
					? $.model
					: closeDialog().run(
							RemoveInstance.make({ instanceId }).pipe(
								Command.match({
									onSuccess: () => Message.Deleted({ instanceId }),
									onFailure: ({ reason }) => Message.Failed({ title: errorTitle, reason }),
								}),
							),
						)
			}
			case 'Deleted':
				return $.props.activeId === message.instanceId
					? $.run(GoHome.make().pipe(Command.asNoop))
					: $.model
			case 'NeededMinecraftAccount':
				return $.evolve({ minecraftRequired: true })
			case 'ClosedMinecraftRequired':
				return $.evolve({ minecraftRequired: false })
			case 'FailedPlay':
				return $.evolve({ launchFailure: () => message.failure })
			case 'ClosedLaunchError':
				return $.evolve({ launchFailure: () => null })
			case 'Failed':
				return $.evolve({ saving: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: { title: message.title, text: message.reason, type: 'error' },
					}),
				)
			case 'Finished':
				return $.evolve({ saving: null })
		}
	},
	subscriptions: ({ model }) =>
		model.menu === null
			? []
			: [
					...(['keydown', 'keyup'] as const).map((event) =>
						HtmlSubscription.onDocument(event, ({ key }) =>
							key === 'Shift' ? Message.HeldShift({ held: event === 'keydown' }) : undefined,
						),
					),
					HtmlSubscription.onWindow('blur', () => Message.HeldShift({ held: false })),
				],
	view: (h, model) => {
		const intl = h.reads.intl
		const recent = recentInstances(h.queries)
		const room = Math.min(model.fits, recent.length, QUICK_INSTANCES_MAX)
		const shown = model.drag?.shown ?? Math.min(model.saving ?? savedCount(h.queries), room)
		const running = AsyncResult.isSuccess(h.queries.processes) ? h.queries.processes.value : []
		const canDrag = room > 0
		const { dialog } = model
		const about = recent.find(({ id }) => id === dialog?.instanceId)
		const configured = recent.find(({ id }) => id === model.configuring?.instanceId)
		return h.div
			.class('flex min-h-0 shrink-0 flex-col items-center gap-1 overflow-hidden')
			.onMount(MeasureRoom({}).pipe(Mount.map((fits) => Message.MeasuredRoom({ fits }))))
			.children(
				Transition(h, {
					key: 'top-divider',
					props: { name: 'top-divider' },
					view: (transition) =>
						transition.el(
							shown > 0 &&
								h.div
									.class('top-divider flex shrink-0 items-center justify-center overflow-hidden')
									.children(h.div.class('h-px w-8 shrink-0 bg-surface-5')),
						),
				}),
				TransitionGroup(h, {
					key: 'instances',
					props: { name: 'quick-instance' },
					view: (list) =>
						h.div
							.class('flex shrink-0 flex-col items-center')
							.onMount(OpenMenusOnShiftEnter({}))
							.attr('aria-label', intl.formatMessage(messages.title))
							.children(
								recent.slice(0, shown).map((instance) => {
									const stop = stopOf(intl, running, instance.id, (force) =>
										Message.ClickedStop({ instanceId: instance.id, force }),
									)
									const installed = instance.installStage === 'installed'
									const serverIds = serversOf(instance, h.queries.cores, h.queries.servers).map(
										({ server }) => server.serverId,
									)
									const isOf = (id: string | null | undefined) =>
										id === instance.id || serverIds.some((serverId) => serverId === id)
									const menu = ActionMenu(h, {
										key: instance.id,
										label: intl.formatMessage(messages.instanceActions),
										atPointer: true,
										open: model.menu === instance.id,
										onOpenChange: (open) => Message.ToggledMenu({ instanceId: instance.id, open }),
										options: [
											stop
												? { ...stop, id: 'stop', icon: StopCircleIcon, danger: true }
												: !instance.launchBlocked
													? {
															id: 'play',
															label: intl.formatMessage(commonMessages.playButton),
															icon: PlayIcon,
															brand: true,
															disabled: isInstalling(instance),
															onPick: Message.ClickedPlay({ instanceId: instance.id }),
														}
													: undefined,
											{
												...folderOption(intl, model.shift, (use) =>
													Message.ClickedFolder({ instanceId: instance.id, use }),
												),
												divided: stop !== undefined || !instance.launchBlocked,
											},
											{
												id: 'edit-icon',
												label: intl.formatMessage(actionMessages.editIcon),
												icon: EditIcon,
												submenu: {
													open: model.iconMenu,
													onOpenChange: (open: boolean) => Message.ToggledIconMenu({ open }),
													options: iconOptions<typeof Message.Type>(intl, instance, {
														onChange: (change) =>
															Message.ClickedIcon({ instanceId: instance.id, change }),
														onEdit: Message.ClickedEditIcon({ instanceId: instance.id }),
													}),
												},
											},
											{
												id: 'duplicate',
												label: intl.formatMessage(actionMessages.duplicate),
												icon: CopyIcon,
												disabled: !installed || instance.quarantined,
												onPick: Message.ClickedDuplicate({ instanceId: instance.id }),
											},
											instance.launchBlocked
												? undefined
												: {
														id: 'create-shortcut',
														label: intl.formatMessage(actionMessages.createShortcut),
														icon: ExternalIcon,
														onPick: Message.ClickedCreateShortcut({ instanceId: instance.id }),
													},
											{
												id: 'settings',
												label: intl.formatMessage(commonMessages.settingsLabel),
												icon: SettingsIcon,
												disabled: isInstalling(instance),
												onPick: Message.ClickedSettings({ instanceId: instance.id }),
											},
											{
												id: 'delete',
												label: intl.formatMessage(actionMessages.deleteAction),
												icon: TrashIcon,
												danger: true,
												fillsOnHover: true,
												divided: true,
												onPick: Message.ClickedDelete({ instanceId: instance.id }),
											},
										].filter((option) => option !== undefined),
										view: (triggers) =>
											triggers
												.context(h.div.class('flex').attr('data-shift-enter-menu', ''))
												.children(
													NavButton(
														h,
														{
															key: `tooltip:${instance.id}`,
															label: instance.name,
															href: instanceHref(instance, h.queries.cores, h.queries.servers),
															primary: isOf(h.props.activeId),
															subpage: isOf(h.props.browsedId),
														},
														InstanceIcon(h, {
															key: `icon:${instance.id}`,
															props: {
																instanceId: instance.id,
																name: '',
																iconPath: instance.iconPath,
																size: '28px',
																class: installed
																	? 'transition-all'
																	: 'scale-[0.85] brightness-[0.25] transition-all',
															},
														}),
														!installed &&
															h.div
																.class(
																	'pointer-events-none absolute inset-0 z-10 flex items-center justify-center',
																)
																.children(SpinnerIcon(h).class('h-4 w-4')),
													),
												),
									})
									return list.el(h.div.key(instance.id).class('quick-instance-item').children(menu))
								}),
							),
				}),
				Tooltip(h, {
					key: 'divider',
					text:
						!canDrag || model.drag !== null
							? null
							: intl.formatMessage(shown === 0 ? messages.dragShowTooltip : messages.dragTooltip),
					side: 'right',
					trigger: h.button
						.key('divider')
						.attrs({
							type: 'button',
							role: 'separator',
							'aria-orientation': 'horizontal',
							'aria-label': intl.formatMessage(messages.title),
							'aria-valuemin': canDrag ? '0' : undefined,
							'aria-valuemax': canDrag ? String(room) : undefined,
							'aria-valuenow': canDrag ? String(shown) : undefined,
							tabindex: canDrag ? '0' : '-1',
						})
						.class(
							'group flex w-full shrink-0 select-none items-center justify-center border-none bg-transparent py-2 outline-none',
							canDrag && 'cursor-ns-resize touch-none',
						)
						.onMount(
							DragDivider({ stepRem: ITEM_REM }).pipe(
								Mount.map((steps) => Message.Dragged({ steps })),
							),
						)
						.on('keydown', ({ key }) =>
							key === 'ArrowUp'
								? Message.Nudged({ by: -1 })
								: key === 'ArrowDown'
									? Message.Nudged({ by: 1 })
									: undefined,
						)
						.children(
							// Two lines make a grip, so it shows where to drag.
							h.div
								.class('flex flex-col gap-0.5')
								.children(
									(canDrag ? ['top', 'bottom'] : ['top']).map((line) =>
										h.div
											.key(line)
											.class(
												'h-px w-8 transition-colors duration-200',
												model.overdrag
													? 'bg-red'
													: canDrag
														? 'bg-surface-5 group-hover:bg-secondary group-focus-visible:bg-secondary'
														: 'bg-surface-5',
											),
									),
								),
						),
				}),
				MinecraftRequiredModal(h, {
					key: 'minecraft-required',
					props: { open: model.minecraftRequired },
					onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
				}),
				LaunchErrorModal(h, {
					key: 'launch-error',
					props: { failure: model.launchFailure },
					onEmit: { Closed: () => Message.ClosedLaunchError() },
				}),
				configured !== undefined &&
					InstanceSettingsModal(h, {
						key: `settings:${model.configuring?.run}`,
						props: {
							open: model.configuring?.open === true,
							instance: configured,
							deleting: h.isRunning(RemoveInstance),
						},
						onEmit: {
							Closed: () => Message.ClosedSettings(),
							Duplicate: () => Message.ClickedDuplicate({ instanceId: configured.id }),
							Delete: () => Message.ClickedDelete({ instanceId: configured.id }),
							OpenAppSettings: ({ tab }) => Message.OpenedAppSettings({ tab }),
						},
					}),
				about !== undefined &&
					dialog?.kind === 'icon' &&
					IconEditorModal(h, {
						key: `icon-editor:${dialog.run}`,
						props: {
							open: dialog.open,
							config: about.iconConfig,
							recents: AsyncResult.getOrElse(h.queries.recentIcons, () => []),
							saving: h.isRunning(SaveEditedIcon),
						},
						onEmit: {
							Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
							Hide: () => Message.ClosedIconEditor(),
						},
					}),
				about !== undefined &&
					dialog?.kind === 'duplicate' &&
					DuplicateInstanceModal(h, {
						key: `duplicate:${dialog.run}`,
						props: { open: dialog.open, instance: about },
						onEmit: { Closed: () => Message.ClosedDuplicate() },
					}),
				DeleteInstanceModal(h, {
					key: 'delete-instance',
					props: {
						open: dialog?.kind === 'delete' && dialog.open,
						instances: dialog?.kind === 'delete' && about !== undefined ? [about] : [],
					},
					onEmit: {
						Confirmed: () => Message.ConfirmedDelete(),
						Closed: () => Message.CancelledDelete(),
					},
				}),
			)
	},
})

/** Every instance but the hidden ones, most recently played first. */
export const recentInstances = ({
	instances,
	hidden,
}: {
	readonly instances: AsyncResult.AsyncResult<ReadonlyArray<Instance>, unknown>
	readonly hidden: AsyncResult.AsyncResult<ReadonlyArray<string>, unknown>
}) => {
	const hiddenIds = new Set(AsyncResult.isSuccess(hidden) ? hidden.value : [])
	return AsyncResult.isSuccess(instances)
		? instances.value.filter((instance) => !hiddenIds.has(instance.id)).toSorted(byRecentlyPlayed)
		: []
}

const savedCount = ({
	settings,
}: {
	readonly settings: AsyncResult.AsyncResult<{ readonly quickInstanceCount: number }, unknown>
}) => (AsyncResult.isSuccess(settings) ? settings.value.quickInstanceCount : QUICK_INSTANCES_MAX)

/** The count to keep: showing all the room has keeps showing as many as fit. */
const saved = (shown: number, room: number) => (shown >= room ? QUICK_INSTANCES_MAX : shown)

export const QuickInstances = QuickInstancesNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LocalInstances.layer,
			HiddenInstances.layer,
			Processes.layer,
			ClientSettings.layer,
			AccountCores.layer,
			CoreServers.layer,
			PlayInstance.layer,
			StopInstance.layer,
			UseInstanceFolder.layer,
			SaveQuickInstanceCount.layer,
			RecentIcons.layer,
			ChangeInstanceIcon.layer,
			SaveEditedIcon.layer,
			CreateShortcut.layer,
			RemoveInstance.layer,
			GoHome.layer,
		),
	),
)
