import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import { CoreHealth, CoreReachable, CoreStorage, dangerous } from '@amberite/client-runtime/servers'
import { Session } from '@amberite/client-runtime/session'
import type { StorageStatus } from '@amberite/contracts/core'
import { PROTOCOL_VERSION } from '@amberite/contracts/protocol'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { SegmentedBar } from '@amberite/effect-ui/components/base/SegmentedBar'
import { Slider } from '@amberite/effect-ui/components/base/Slider'
import { Toggle } from '@amberite/effect-ui/components/base/Toggle'
import { ActionMenu } from '@amberite/effect-ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/effect-ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { useFormatBytes } from '@amberite/effect-ui/composables/format-bytes'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { answer } from '../servers.ts'
import { AddCore } from './AddCore.ts'

const GiB = 1024 ** 3
/** The daily transfer slider's top, unless the saved cap is higher. */
const TRANSFER_TOP_GIB = 250

const Core = Schema.Struct({ id: Schema.String, name: Schema.String })

/** The storage settings one change sets, leaving the Core's other settings as they are. */
const StorageChange = Schema.Struct({
	storageEnabled: Schema.optionalKey(Schema.Boolean),
	storageCap: Schema.optionalKey(Schema.Number),
	storageEgressCap: Schema.optionalKey(Schema.Number),
})

const Message = UiSchema.TaggedEnum({
	Picked: { coreId: Schema.String },
	ToggledPicker: { open: Schema.Boolean },
	ToggledAdd: { open: Schema.Boolean },
	ClickedRemove: { core: Core },
	ConfirmedRemove: {},
	HidConfirm: {},
	Removed: {},
	ToggledPool: { core: Core, on: Schema.Boolean },
	MovedCap: { gib: Schema.Number },
	MovedTransfer: { gib: Schema.Number },
	RestedCap: { core: Core, gib: Schema.Number },
	RestedTransfer: { core: Core, gib: Schema.Number },
	Saved: {},
	SaveFailed: { core: Core },
	ClickedUpdate: { core: Core },
	Updating: { core: Core, version: Schema.String },
	Failed: { title: Schema.String, message: Schema.String },
})

/**
 * Takes a Core off the account and forgets this device's session there. Its servers stay on it,
 * out of reach until it is added again.
 */
export class RemoveCore extends Command.Service<RemoveCore>()('servers/RemoveCore', {
	args: { core: Core },
	success: Message,
	invalidates: () => [AccountCores],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const desktop = yield* Desktop
			const { signedIn } = yield* Session
			return ({ core }) =>
				Effect.gen(function* () {
					yield* backend.RemoveCore({ id: core.id })
					const account = yield* SubscriptionRef.get(signedIn)
					if (account !== null)
						yield* desktop.SignOutOfCore({ coreId: core.id, account: account.userId })
				}).pipe(
					answer(
						() => Message.Removed(),
						(message) => Message.Failed({ title: `Could not remove ${core.name}`, message }),
					),
				)
		}),
	)
}

/** Changes what a Core lends the pool, on top of its settings as they are now. */
export class SaveCoreStorage extends Command.Service<SaveCoreStorage>()('servers/SaveCoreStorage', {
	args: { core: Core, change: StorageChange },
	success: Message,
	invalidates: ({ core }) => [CoreStorage.entry({ coreId: core.id })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ core, change }) =>
					Effect.scoped(
						Effect.gen(function* () {
							const client = yield* cores.client(core.id)
							const settings = yield* client.GetServerSettings()
							yield* client.SetServerSettings({ settings: { ...settings, ...change } })
						}),
					).pipe(
						Effect.match({
							onSuccess: () => Message.Saved(),
							onFailure: () => Message.SaveFailed({ core }),
						}),
					),
		),
	)
}

/** Has a Core install its newest release. It restarts right after answering. */
export class UpdateCore extends Command.Service<UpdateCore>()('servers/UpdateCore', {
	args: { core: Core },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ core }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const client = yield* cores.client(core.id)
						return yield* client.InstallUpdate(
							{ allowDowngrade: null, retry: null },
							yield* dangerous(core.id),
						)
					}),
				).pipe(
					Effect.provideService(Backend, backend),
					Effect.matchCause({
						onSuccess: ({ version }) => Message.Updating({ core, version }),
						onFailure: (cause) =>
							Message.Failed({
								title: `Could not update ${core.name}`,
								message: causeMessage(cause),
							}),
					}),
				)
		}),
	)
}

type Picked = { readonly selected: string | null }

/** The Core the tab shows: the one picked, else the account's first. */
const pickedCore = (
	cores: AsyncResult.AsyncResult<ReadonlyArray<typeof Core.Type> | null, unknown>,
	{ selected }: Picked,
) => {
	const all = AsyncResult.getOrElse(cores, () => null) ?? []
	return all.find((core) => core.id === selected) ?? all[0]
}

/**
 * Settings' Cores tab, for one of the account's Cores picked at the top: whether it is reached,
 * whether it speaks this App's protocol, the storage it lends the pool and its daily transfer.
 */
export const CoresSettings = Html.component({
	name: 'CoresSettings',
	props: Schema.Struct({}),
	model: Schema.Struct({
		selected: Schema.NullOr(Schema.String),
		picking: Schema.Boolean,
		adding: Schema.Boolean,
		removing: Schema.NullOr(Core),
		/** The sliders while they move, in GiB. Null: the saved caps. */
		cap: Schema.NullOr(Schema.Number),
		transfer: Schema.NullOr(Schema.Number),
		/** The Core an update was installed on, whose update button stays off. */
		updated: Schema.NullOr(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		reachable: {
			query: CoreReachable,
			args: ({ model, queries }) => {
				const core = pickedCore(queries.cores, model)
				return core && { coreId: core.id }
			},
		},
		health: {
			query: CoreHealth,
			args: ({ model, queries }) => {
				const core = pickedCore(queries.cores, model)
				return core && AsyncResult.getOrElse(queries.reachable, () => false)
					? { coreId: core.id }
					: undefined
			},
		},
		storage: {
			query: CoreStorage,
			args: ({ model, queries }) => {
				const core = pickedCore(queries.cores, model)
				return core && AsyncResult.getOrElse(queries.reachable, () => false)
					? { coreId: core.id }
					: undefined
			},
		},
		shared: {
			query: AccountShareStorage,
			args: ({ queries }) => (AsyncResult.isSuccess(queries.storage) ? {} : undefined),
		},
	},
})
	.make({
		init: () => ({
			selected: null,
			picking: false,
			adding: false,
			removing: null,
			cap: null,
			transfer: null,
			updated: null,
		}),
		update: {
			Picked: ($, { coreId }) =>
				$.evolve({ selected: coreId, picking: false, cap: null, transfer: null }),
			ToggledPicker: ($, { open }) => $.evolve({ picking: open }),
			ToggledAdd: ($, { open }) => $.evolve({ adding: open, picking: false }),
			ClickedRemove: ($, { core }) => $.evolve({ removing: core }),
			ConfirmedRemove: ($) =>
				$.model.removing === null ? $.model : $.run(RemoveCore.make({ core: $.model.removing })),
			HidConfirm: ($) => $.evolve({ removing: null }),
			Removed: ($) => $.evolve({ selected: null, cap: null, transfer: null }),
			ToggledPool: ($, { core, on }) =>
				$.run(SaveCoreStorage.make({ core, change: { storageEnabled: on } })),
			MovedCap: ($, { gib }) => $.evolve({ cap: gib }),
			MovedTransfer: ($, { gib }) => $.evolve({ transfer: gib }),
			RestedCap: ($, { core, gib }) =>
				$.set({ ...$.model, cap: gib }).run(
					SaveCoreStorage.make({ core, change: { storageCap: gib * GiB } }),
				),
			RestedTransfer: ($, { core, gib }) =>
				$.set({ ...$.model, transfer: gib }).run(
					SaveCoreStorage.make({ core, change: { storageEgressCap: gib * GiB } }),
				),
			Saved: ($) => $.model,
			SaveFailed: ($, { core }) =>
				$.set({ ...$.model, cap: null, transfer: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: `Could not change ${core.name}`,
							text: 'Check that the Core is online, then try again.',
							type: 'error',
						},
					}),
				),
			ClickedUpdate: ($, { core }) => $.run(UpdateCore.make({ core })),
			Updating: ($, { core, version }) =>
				$.set({ ...$.model, updated: core.id }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: `Updating ${core.name} to ${version}`,
							text: 'It restarts in a moment.',
							type: 'success',
						},
					}),
				),
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h, model) => {
			const { cores } = h.queries
			const addCore = AddCore(h, {
				key: 'add-core',
				props: { open: model.adding },
				onEmit: { Hide: () => Message.ToggledAdd({ open: false }) },
			})
			if (AsyncResult.isFailure(cores))
				return h.p
					.attr('role', 'alert')
					.class('m-0 text-red')
					.children('Could not load your Cores.')
			if (!AsyncResult.isSuccess(cores)) return h.div
			if (cores.value === null)
				return h.p.class('m-0 text-secondary').children('Sign in to add a Core.')
			const core = pickedCore(cores, model)
			if (core === undefined)
				return h.div.class('flex items-center justify-between gap-4').children(
					h.span.class('text-secondary').children('No Cores'),
					Button(h, {})
						.on('click', Message.ToggledAdd({ open: true }))
						.children(PlusIcon(h), 'Add Core'),
					addCore,
				)

			const picked = { id: core.id, name: core.name }
			const online = AsyncResult.isSuccess(h.queries.reachable)
				? h.queries.reachable.value
				: undefined
			const health = h.queries.health
			const protocol = AsyncResult.isSuccess(health) ? health.value.protocol : PROTOCOL_VERSION
			const storage = AsyncResult.isSuccess(h.queries.storage) ? h.queries.storage.value : null
			const saving = h.isRunning(SaveCoreStorage)
			const formatBytes = useFormatBytes(h.reads.intl)
			const info = (key: string, text: string) =>
				Tooltip(h, {
					key,
					text,
					trigger: h.button
						.attrs({ type: 'button', 'aria-label': text })
						.class('flex cursor-default border-0 bg-transparent p-0 text-secondary')
						.children(InfoIcon(h).class('size-4').attr('aria-hidden', 'true')),
				})
			const heading = (id: string, text: string, tip?: string) =>
				h.h2
					.class('m-0 flex items-center gap-2 text-lg font-semibold text-contrast')
					.children(
						h.span.attr('id', id).children(text),
						tip !== undefined && info(`${id}-info`, tip),
					)

			return h.div.class('flex flex-col gap-6').children(
				h.div.class('flex items-center gap-3').children(
					ActionMenu(h, {
						key: 'picker',
						label: 'Cores',
						open: model.picking,
						onOpenChange: (open) => Message.ToggledPicker({ open }),
						options: [
							...cores.value.map((each) => ({
								id: each.id,
								label: each.name,
								onPick: Message.Picked({ coreId: each.id }),
							})),
							{
								id: 'add',
								label: 'Add Core',
								icon: PlusIcon,
								onPick: Message.ToggledAdd({ open: true }),
							},
						],
						view: (t) =>
							t.button(
								Button(h, {}).children(
									h.span.class('max-w-64 truncate').children(core.name),
									DropdownIcon(h),
								),
							),
					}),
					online !== undefined &&
						h.span
							.class(`flex items-center gap-2 ${online ? 'text-secondary' : 'text-red'}`)
							.children(
								h.span
									.attr('aria-hidden', 'true')
									.class(`size-2 shrink-0 rounded-full ${online ? 'bg-green' : 'bg-red'}`),
								online ? 'Online' : 'Offline',
							),
				),
				protocol < PROTOCOL_VERSION &&
					Admonition(h, {
						type: 'warning',
						body: 'This Core is out of date. Update this Core.',
						actions: [
							Button(h, { disabled: h.isRunning(UpdateCore) || model.updated === core.id })
								.on('click', Message.ClickedUpdate({ core: picked }))
								.children(UpdatedIcon(h), 'Update this Core'),
						],
					}),
				protocol > PROTOCOL_VERSION &&
					Admonition(h, {
						type: 'warning',
						body: 'This Core is newer than this App. Update Amberite.',
					}),
				storage !== null && [
					h.section
						.attr('aria-labelledby', 'core-pool-title')
						.class('flex flex-col gap-3')
						.children(
							h.div.class('flex items-center justify-between gap-4').children(
								heading(
									'core-pool-title',
									'Pool storage',
									"Lend part of this disk to the pool. Friends' shared files are stored here, encrypted. Off, your shares stay private.",
								),
								Toggle(h, {
									value: storage.enabled,
									label: 'Pool storage',
									disabled: saving,
									onInput: (on) => Message.ToggledPool({ core: picked, on }),
								}),
							),
							storage.enabled &&
								!storage.service &&
								Admonition(h, {
									type: 'warning',
									body: "Friends can't store files here until Core runs as a service.",
								}),
						),
					storageSection(h, {
						core: picked,
						storage,
						own: AsyncResult.getOrElse(h.queries.shared, () => null)?.shares ?? [],
						capGiB: model.cap ?? Math.round(storage.cap / GiB),
						saving,
						formatBytes,
					}),
					h.section
						.attr('aria-labelledby', 'core-transfer-title')
						.class('flex flex-col gap-2.5')
						.children(
							heading(
								'core-transfer-title',
								'Daily transfer',
								'How much this computer uploads to friends a day. Lower it if your internet has a data cap. Once it is reached, friends download from another copy.',
							),
							transferSlider(h, {
								core: picked,
								gib: model.transfer ?? Math.round(storage.egressCap / GiB),
								saving,
							}),
						),
				],
				h.div.children(
					Button(h, {
						type: 'colored-text',
						color: 'red',
						disabled: h.isRunning(RemoveCore),
					})
						.on('click', Message.ClickedRemove({ core: picked }))
						.children(UnlinkIcon(h), 'Remove Core'),
				),
				addCore,
				ConfirmModal(h, {
					key: 'remove',
					props: {
						open: model.removing !== null && !h.isRunning(RemoveCore),
						title: `Remove ${model.removing?.name ?? 'this Core'}?`,
						description:
							"Its servers stay on it, but you can't manage them until you add it again.",
						proceedLabel: 'Remove',
						proceedIcon: UnlinkIcon,
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedRemove(),
						Hide: () => Message.HidConfirm(),
						AfterHide: () => undefined,
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				RemoveCore.layer,
				SaveCoreStorage.layer,
				UpdateCore.layer,
				AccountCores.layer,
				AccountShareStorage.layer,
				CoreReachable.layer,
				CoreHealth.layer,
				CoreStorage.layer,
			),
		),
	)

type M = typeof Message.Type

/** What the Core holds, split into the account's shares, friends' and the room left, and its cap. */
const storageSection = (
	h: Html.H<M>,
	{
		core,
		storage,
		own: shares,
		capGiB,
		saving,
		formatBytes,
	}: {
		readonly core: typeof Core.Type
		readonly storage: StorageStatus
		readonly own: ReadonlyArray<{ readonly size: number; readonly cores: ReadonlyArray<string> }>
		readonly capGiB: number
		readonly saving: boolean
		readonly formatBytes: (bytes: number, decimals?: number) => string
	},
) => {
	// Shares save space between versions, so this is an estimate kept within what the Core holds.
	const own = Math.min(
		shares
			.filter((share) => share.cores.includes(core.id))
			.reduce((sum, share) => sum + share.size, 0),
		storage.used,
	)
	const diskGiB = Math.max(Math.floor((storage.used + storage.free) / GiB), 1)
	const segments = [
		{ id: 'own', label: 'Your shares', value: own, color: 'bg-blue' },
		{ id: 'friends', label: "Friends' shares", value: storage.used - own, color: 'bg-purple' },
		{
			id: 'room',
			label: 'Room left',
			value: Math.max(storage.cap - storage.used, 0),
			color: 'bg-gray',
		},
	].map((segment) => ({ ...segment, display: formatBytes(segment.value, 1) }))
	return h.section
		.attr('aria-labelledby', 'core-storage-title')
		.class('flex flex-col gap-3')
		.children(
			h.div
				.class('flex items-baseline justify-between gap-4')
				.children(
					h.h2
						.attr('id', 'core-storage-title')
						.class('m-0 text-lg font-semibold text-contrast')
						.children('Storage'),
					h.span
						.class('font-semibold tabular-nums text-contrast')
						.children(`${formatBytes(storage.used, 1)} of ${formatBytes(storage.cap, 0)}`),
				),
			SegmentedBar(h, { segments, legend: true, max: storage.used + storage.free }),
			Slider(h, {
				value: capGiB,
				min: 1,
				max: Math.max(diskGiB, capGiB),
				unit: 'GiB',
				label: 'Storage limit in GiB',
				disabled: saving,
				onInput: (gib) => Message.MovedCap({ gib }),
				onChange: (gib) => Message.RestedCap({ core, gib }),
			}),
		)
}

const transferSlider = (
	h: Html.H<M>,
	{
		core,
		gib,
		saving,
	}: { readonly core: typeof Core.Type; readonly gib: number; readonly saving: boolean },
) =>
	Slider(h, {
		value: gib,
		min: 1,
		max: Math.max(TRANSFER_TOP_GIB, gib),
		unit: 'GiB',
		label: 'Daily transfer in GiB',
		disabled: saving,
		onInput: (gib) => Message.MovedTransfer({ gib }),
		onChange: (gib) => Message.RestedTransfer({ core, gib }),
	})
