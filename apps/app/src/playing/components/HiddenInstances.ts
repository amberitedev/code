import { instanceList } from '@amberite/client-runtime/instanceList'
import { GetUsers, WatchAccount } from '@amberite/client-runtime/queries/desktop'
import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { Launching } from '@amberite/client-runtime/queries/playing/Launching'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import {
	AccessibleShare,
	accessibleShares,
	ShareJoinPreview,
} from '@amberite/client-runtime/queries/sharing'
import type { AccountState } from '@amberite/contracts/desktop'
import { IconConfig, type Instance } from '@amberite/contracts/engine'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArchiveIcon from '@modrinth/assets/icons/archive.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import type { View } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { SettingsTab } from '../../settings/message.ts'
import { InstallShare, JoinShare } from '../../sharing/components/JoinShare.ts'
import { ShareFailed, shareFailedNotification } from '../../sharing/share-errors.ts'
import { OpenedSettings, Settings } from '../../shell/open-settings.ts'
import {
	ActionFailed,
	ChangeInstanceIcon,
	CreateShortcut,
	GiveUpShare,
	PlayInstance,
	RemoveInstance,
	SetInstanceHidden,
	StopInstance,
	UseInstanceFolder,
} from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { isInstalling, loaderLabel } from '../instance.ts'
import { messages as libraryMessages } from '../libraryText.ts'
import { DeleteInstanceModal } from './DeleteInstanceModal.ts'
import { DuplicateInstanceModal } from './DuplicateInstanceModal.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'
import { LaunchErrorModal } from './LaunchErrorModal.ts'
import { giveUpModal } from './Library.ts'
import {
	instanceOptions,
	sharedBadge,
	sharedBy,
	shareIcon,
	shareOptions,
	visibilityOption,
	waiting,
} from './LibraryCards.ts'
import { MinecraftRequiredModal } from './MinecraftRequiredModal.ts'
import { stopOf } from '../stop.ts'

const messages = defineMessages({
	description: {
		id: 'app.settings.archived.description',
		defaultMessage:
			"Instances you've archived from your library on this device. Archived instances aren't synced with your Amberite account.",
	},
	empty: {
		id: 'app.settings.archived.empty-state.title',
		defaultMessage: 'Nothing archived',
	},
	emptyHint: {
		id: 'app.settings.archived.empty-state.description',
		defaultMessage:
			'Right-click an instance in your library and choose Archive to put it away here.',
	},
	moreOptions: {
		id: 'app.behavior-settings.hidden-instances.more-options',
		defaultMessage: 'More options',
	},
	notInstalled: {
		id: 'app.behavior-settings.hidden-instances.not-installed',
		defaultMessage: 'Not installed',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedOpen: { instanceId: Schema.String },
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	ToggledIconMenu: { open: Schema.Boolean },
	HeldShift: { held: Schema.Boolean },
	ClickedShow: { id: Schema.String },
	ClickedPlay: { instanceId: Schema.String },
	ClickedStop: { instanceId: Schema.String, force: Schema.Boolean },
	ClickedFolder: { instanceId: Schema.String, use: Schema.Literals(['open', 'copy']) },
	ClickedIcon: { instanceId: Schema.String, change: Schema.Literals(['pick', 'remove']) },
	ClickedEditIcon: { instanceId: Schema.String },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClickedDuplicate: { instanceId: Schema.String },
	ClickedCreateShortcut: { instanceId: Schema.String, name: Schema.String },
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	ClickedSettings: { instanceId: Schema.String },
	ClosedSettings: {},
	OpenedAppSettings: { tab: SettingsTab },
	ClickedDelete: { instanceId: Schema.String },
	ConfirmedDelete: {},
	ClosedDialog: {},
	ClickedInstall: { share: AccessibleShare },
	AcceptedInstall: { preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	ClosedInstall: {},
	StartedInstall: {},
	FailedInstall: { failed: ShareFailed },
	ClickedGiveUp: { share: AccessibleShare },
	ConfirmedGiveUp: {},
	ClosedGiveUp: {},
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
	Failed: { title: Schema.optional(Schema.String), reason: Schema.String },
	Finished: {},
})
type Message = typeof Message.Type

const HiddenInstancesSettingsEvents = UiSchema.TaggedEnum({
	/** An instance opened or installs, which the settings make way for. */
	Opened: {},
})

const Model = Schema.Struct({
	/** The row whose menu is open. */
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
	/** The share the install dialog asks about, then the one on its way in. */
	joining: Schema.NullOr(AccessibleShare),
	installing: Schema.NullOr(Schema.String),
	givingUp: Schema.NullOr(Schema.Struct({ share: AccessibleShare, open: Schema.Boolean })),
	minecraftRequired: Schema.Boolean,
	launchFailure: Schema.NullOr(ActionFailed),
})

const finished = Command.match({
	onSuccess: () => Message.Finished(),
	onFailure: ({ reason }: ActionFailed) => Message.Failed({ reason }),
})

/** Settings' Archived page: what is hidden from the library, and the way to bring it back. */
export const HiddenInstancesSettingsNoDeps = Html.component({
	name: 'HiddenInstancesSettings',
	model: Model,
	message: Message,
	events: HiddenInstancesSettingsEvents,
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
		launching: { query: Launching, args: () => ({}) },
		owners: {
			query: GetUsers,
			args: ({ queries }) => {
				const ids = hiddenEntries(queries).flatMap((entry) =>
					entry._tag === 'Share' && !entry.share.owned ? [entry.share.ownerId] : [],
				)
				return ids.length === 0 ? undefined : { ids: [...new Set(ids)].toSorted() }
			},
		},
		recentIcons: {
			query: RecentIcons,
			args: ({ model }) => (model.dialog?.kind === 'icon' ? {} : undefined),
		},
	},
}).make({
	init: () => ({
		menu: null,
		iconMenu: false,
		shift: false,
		dialog: null,
		configuring: null,
		joining: null,
		installing: null,
		givingUp: null,
		minecraftRequired: false,
		launchFailure: null,
	}),
	update: ($, message) => {
		const { formatMessage } = $.reads.intl
		const openDialog = (kind: 'icon' | 'duplicate' | 'delete', instanceId: string) =>
			$.evolve({
				dialog: { kind, instanceId, open: true, run: ($.model.dialog?.run ?? 0) + 1 },
			})
		const closeDialog = () =>
			$.evolve({ dialog: $.model.dialog && { ...$.model.dialog, open: false } })
		const closeSettings = () =>
			$.evolve({ configuring: $.model.configuring && { ...$.model.configuring, open: false } })
		const closeGiveUp = () =>
			$.evolve({ givingUp: $.model.givingUp && { ...$.model.givingUp, open: false } })
		switch (message._tag) {
			case 'ClickedOpen':
				return $.emit(HiddenInstancesSettingsEvents.Opened()).run(
					Router.push(AppRoute, {
						_tag: 'InstanceContent',
						params: { id: message.instanceId },
						search: {},
					}).pipe(Command.asNoop),
				)
			case 'ToggledMenu':
				return message.open
					? $.evolve({ menu: message.id, iconMenu: false, shift: false })
					: $.model.menu === message.id
						? $.evolve({ menu: null, iconMenu: false })
						: $.model
			case 'ToggledIconMenu':
				return $.evolve({ iconMenu: message.open })
			case 'HeldShift':
				return $.evolve({ shift: message.held })
			case 'ClickedShow':
				return $.run(
					SetInstanceHidden.make({ instanceId: message.id, hidden: false }).pipe(finished),
				)
			case 'ClickedPlay':
				return $.run(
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
				return $.run(
					StopInstance.make({ instanceId: message.instanceId, force: message.force }).pipe(
						finished,
					),
				)
			case 'ClickedFolder':
				return $.run(
					UseInstanceFolder.make({ instanceId: message.instanceId, use: message.use }).pipe(
						finished,
					),
				)
			case 'ClickedIcon':
				return $.run(
					ChangeInstanceIcon.make({ instanceId: message.instanceId, change: message.change }).pipe(
						finished,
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
									onSuccess: () => Message.ClosedDialog(),
									onFailure: ({ reason }) => Message.Failed({ reason }),
								}),
							),
						)
			case 'ClickedDuplicate':
				return openDialog('duplicate', message.instanceId)
			case 'ClickedCreateShortcut':
				return $.run(
					CreateShortcut.make({ instanceId: message.instanceId, name: message.name }).pipe(
						Command.match({
							onSuccess: (path) => Message.CreatedShortcut({ path }),
							onFailure: ({ reason }) =>
								Message.Failed({ title: formatMessage(libraryMessages.shortcutFailed), reason }),
						}),
					),
				)
			case 'CreatedShortcut':
				return message.path === null
					? $.model
					: $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: formatMessage(libraryMessages.shortcutCreated),
									type: 'success',
								},
							}),
						)
			case 'ClickedSettings':
				return $.evolve({
					configuring: {
						instanceId: message.instanceId,
						open: true,
						run: ($.model.configuring?.run ?? 0) + 1,
					},
				})
			case 'ClosedSettings':
				return closeSettings()
			case 'OpenedAppSettings':
				return closeSettings().send(Settings, OpenedSettings({ tab: message.tab }))
			case 'ClickedDelete':
				return openDialog('delete', message.instanceId)
			case 'ConfirmedDelete':
				return $.model.dialog === null
					? $.model
					: closeDialog().run(
							RemoveInstance.make({ instanceId: $.model.dialog.instanceId }).pipe(finished),
						)
			case 'ClosedDialog':
				return closeDialog()
			case 'ClickedInstall':
				return $.model.installing === message.share.id
					? $.model
					: $.evolve({ joining: message.share })
			case 'AcceptedInstall': {
				const share = $.model.joining
				return share === null
					? $.model
					: $.evolve({ joining: null, installing: share.id }).run(
							InstallShare.make({
								source: { _tag: 'Joined', share },
								preview: message.preview,
								sandbox: message.sandbox,
							}).pipe(
								Command.match({
									onSuccess: () => Message.StartedInstall(),
									onFailure: (failed) => Message.FailedInstall({ failed }),
								}),
							),
						)
			}
			case 'ClosedInstall':
				return $.evolve({ joining: null })
			case 'StartedInstall':
				return $.evolve({ installing: null }).emit(HiddenInstancesSettingsEvents.Opened())
			case 'FailedInstall':
				return $.evolve({ installing: null }).send(
					Notifications,
					shareFailedNotification($.reads.intl, message.failed),
				)
			case 'ClickedGiveUp':
				return $.evolve({ givingUp: { share: message.share, open: true } })
			case 'ConfirmedGiveUp': {
				const { givingUp } = $.model
				return givingUp === null
					? $.model
					: closeGiveUp().run(
							GiveUpShare.make({
								sharedInstanceId: givingUp.share.id,
								owned: givingUp.share.owned,
							}).pipe(finished),
						)
			}
			case 'ClosedGiveUp':
				return closeGiveUp()
			case 'NeededMinecraftAccount':
				return $.evolve({ minecraftRequired: true })
			case 'ClosedMinecraftRequired':
				return $.evolve({ minecraftRequired: false })
			case 'FailedPlay':
				return $.evolve({ launchFailure: () => message.failure })
			case 'ClosedLaunchError':
				return $.evolve({ launchFailure: () => null })
			case 'Failed':
				return $.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: message.title ?? formatMessage(commonMessages.errorNotificationTitle),
							text: message.reason,
							type: 'error',
						},
					}),
				)
			case 'Finished':
				return $.model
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
		const t = intl.formatMessage
		const { queries } = h
		// Only an account can hide something from its library.
		if (!AsyncResult.isSuccess(queries.account) || queries.account.value._tag === 'SignedOut')
			return h.div.class('hidden')
		const entries = hiddenEntries(queries)
		const running = AsyncResult.getOrElse(queries.processes, () => [])
		const starting = AsyncResult.getOrElse(queries.launching, (): ReadonlyArray<string> => [])
		const people = AsyncResult.getOrElse(queries.owners, () => []).map((user) => ({
			...user,
			userId: user.id,
		}))
		const { dialog } = model
		const instanceOf = (id: string | undefined) =>
			entries.flatMap((entry) =>
				entry._tag === 'Local' && entry.id === id ? [entry.instance] : [],
			)[0]
		const about = instanceOf(dialog?.instanceId)
		const configured = instanceOf(model.configuring?.instanceId)
		const show = (id: string) => visibilityOption(intl, true, Message.ClickedShow({ id }))
		const menuOf = (id: string, options: ReadonlyArray<ActionMenuOption<Message>>) =>
			ActionMenu(h, {
				key: `more:${id}`,
				label: t(messages.moreOptions),
				open: model.menu === id,
				onOpenChange: (open) => Message.ToggledMenu({ id, open }),
				options,
				view: (triggers) =>
					triggers
						.button(IconButton(h, { label: t(messages.moreOptions), type: 'quiet' }))
						.children(MoreVerticalIcon(h).class('size-5')),
			})
		const instanceRow = (instance: Instance) => {
			const { id, name } = instance
			const stop = stopOf(intl, running, id, (force) =>
				Message.ClickedStop({ instanceId: id, force }),
			)
			const installing = isInstalling(instance)
			return hiddenRow(h, {
				id,
				name,
				label: t(libraryMessages.openWithName, { name }),
				onClick: installing ? undefined : Message.ClickedOpen({ instanceId: id }),
				picture: [
					InstanceIcon(h, {
						key: `icon:${id}`,
						props: {
							instanceId: id,
							name,
							iconPath: instance.iconPath,
							size: '56px',
							noShadow: true,
							class: '!rounded-2xl',
						},
					}),
					stop === undefined &&
						(installing || starting.includes(id)) &&
						waiting(h, true, t(libraryMessages.installing)),
				],
				about: [h.span.class('truncate').children(loaderLabel(instance))],
				menu: menuOf(
					id,
					instanceOptions<Message>(
						intl,
						instance,
						{
							starting: starting.includes(id),
							shift: model.shift,
							iconMenu: {
								open: model.menu === id && model.iconMenu,
								onOpenChange: (open) => Message.ToggledIconMenu({ open }),
							},
						},
						{
							play: Message.ClickedPlay({ instanceId: id }),
							stop,
							folder: (use) => Message.ClickedFolder({ instanceId: id, use }),
							icon: (change) => Message.ClickedIcon({ instanceId: id, change }),
							editIcon: Message.ClickedEditIcon({ instanceId: id }),
							duplicate: Message.ClickedDuplicate({ instanceId: id }),
							shortcut: Message.ClickedCreateShortcut({ instanceId: id, name }),
							settings: Message.ClickedSettings({ instanceId: id }),
							visibility: show(id),
							delete: Message.ClickedDelete({ instanceId: id }),
						},
					),
				),
			})
		}
		const shareRow = (share: AccessibleShare) => {
			const { id, name } = share
			const by = sharedBy({ people }, share.owned, share.ownerId)
			const install = Message.ClickedInstall({ share })
			return hiddenRow(h, {
				id,
				name,
				label: t(libraryMessages.installWithName, { name }),
				onClick: install,
				pictureClass: 'bg-surface-1',
				picture: [
					h.div.class('size-14 overflow-hidden rounded-2xl opacity-50').children(
						shareIcon(h, share, {
							key: `icon:${id}`,
							size: '56px',
							class: '!rounded-2xl !outline-none',
						}),
					),
					by !== undefined && sharedBadge(h, { intl, compact: true }, by, '!left-1 !top-1'),
					model.installing === id && waiting(h, true, t(libraryMessages.installing)),
				],
				about: [
					h.span.class('shrink-0').children(t(messages.notInstalled)),
					BulletDivider(h).class('shrink-0'),
					h.span.class('truncate').children(loaderLabel(share)),
				],
				menu: menuOf(
					id,
					shareOptions<Message>(intl, share, {
						install,
						visibility: show(id),
						giveUp: Message.ClickedGiveUp({ share }),
					}),
				),
			})
		}
		return h.section.children(
			entries.length > 0 &&
				h.p.class('m-0 px-1 leading-snug text-secondary').children(t(messages.description)),
			entries.length === 0
				? // In the middle of the page, and never so tall that an empty page scrolls.
					h.div.class('grid min-h-[min(66vh,52rem)] place-items-center').children(
						EmptyState(h, {
							icon: ArchiveIcon,
							heading: t(messages.empty),
							description: t(messages.emptyHint),
							hidePattern: true,
						}),
					)
				: h.div
						.class('mt-4 flex flex-col gap-2')
						.children(
							entries.map((entry) =>
								entry._tag === 'Local' ? instanceRow(entry.instance) : shareRow(entry.share),
							),
						),
			model.joining !== null &&
				JoinShare(h, {
					key: 'install',
					props: { source: { _tag: 'Joined', share: model.joining } },
					onEmit: {
						Accepted: (accepted) => Message.AcceptedInstall(accepted),
						Skipped: () => Message.ClosedInstall(),
						Closed: () => Message.ClosedInstall(),
					},
				}),
			giveUpModal<Message>(
				h,
				intl,
				{
					shares: model.givingUp === null ? [] : [model.givingUp.share],
					open: model.givingUp?.open === true,
				},
				{ confirm: Message.ConfirmedGiveUp(), cancel: Message.ClosedGiveUp() },
			),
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
						recents: AsyncResult.getOrElse(queries.recentIcons, () => []),
						saving: h.isRunning(SaveEditedIcon),
					},
					onEmit: {
						Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
						Hide: () => Message.ClosedDialog(),
					},
				}),
			about !== undefined &&
				dialog?.kind === 'duplicate' &&
				DuplicateInstanceModal(h, {
					key: `duplicate:${dialog.run}`,
					props: { open: dialog.open, instance: about },
					onEmit: { Closed: () => Message.ClosedDialog() },
				}),
			DeleteInstanceModal(h, {
				key: 'delete-instance',
				props: {
					open: dialog?.kind === 'delete' && dialog.open,
					instances: dialog?.kind === 'delete' && about !== undefined ? [about] : [],
				},
				onEmit: {
					Confirmed: () => Message.ConfirmedDelete(),
					Closed: () => Message.ClosedDialog(),
				},
			}),
		)
	},
})

/** What is hidden, last hidden first: this computer's instances, and the shares it does not have. */
const hiddenEntries = ({
	account,
	instances,
	hidden,
}: {
	readonly account: AsyncResult.AsyncResult<AccountState, unknown>
	readonly instances: AsyncResult.AsyncResult<ReadonlyArray<Instance>, unknown>
	readonly hidden: AsyncResult.AsyncResult<ReadonlyArray<string>, unknown>
}) => {
	if (!AsyncResult.isSuccess(instances) || !AsyncResult.isSuccess(hidden)) return []
	const entries = instanceList({
		local: instances.value,
		servers: [],
		shares: AsyncResult.isSuccess(account) ? accessibleShares(account.value) : [],
	})
	return hidden.value.flatMap((id) =>
		entries.flatMap((entry) => (entry.id === id && entry._tag !== 'Server' ? [entry] : [])),
	)
}

/** A row that opens or installs what it shows, with its actions behind the button at its end. */
const hiddenRow = <R>(
	h: Html.H<Message>,
	row: {
		readonly id: string
		readonly name: string
		readonly label: string
		readonly onClick: Message | undefined
		readonly picture: View.Children<Message, R>
		readonly pictureClass?: string
		readonly about: View.Children<Message, R>
		readonly menu: View.Content<Message, R>
	},
) =>
	h.div
		.key(row.id)
		.class(
			'card-surface relative flex items-center gap-3 rounded-xl border-0 p-3 shadow-none transition-[filter] hover:brightness-110',
		)
		.children(
			h.button
				.attrs({ type: 'button', 'aria-label': row.label })
				.class(
					'absolute inset-0 z-[1] cursor-pointer rounded-xl border-none bg-transparent -outline-offset-2',
				)
				.on('click', () => row.onClick),
			h.div
				.class('relative flex shrink-0 overflow-clip rounded-2xl', row.pictureClass)
				.children(row.picture),
			h.div
				.class('flex min-w-0 flex-1 flex-col gap-0.5')
				.children(
					h.span.class('truncate font-semibold text-contrast').children(row.name),
					h.div
						.class('flex min-w-0 items-center gap-1.5 text-sm font-medium text-secondary')
						.children(row.about),
				),
			h.div.class('relative z-[1] shrink-0').children(row.menu),
		)

export const HiddenInstancesSettings = HiddenInstancesSettingsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAccount.layer,
			LocalInstances.layer,
			HiddenInstances.layer,
			Processes.layer,
			Launching.layer,
			GetUsers.layer,
			RecentIcons.layer,
			SetInstanceHidden.layer,
			PlayInstance.layer,
			StopInstance.layer,
			UseInstanceFolder.layer,
			ChangeInstanceIcon.layer,
			SaveEditedIcon.layer,
			CreateShortcut.layer,
			RemoveInstance.layer,
			InstallShare.layer,
			GiveUpShare.layer,
		),
	),
)
