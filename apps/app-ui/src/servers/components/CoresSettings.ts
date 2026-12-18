import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { AccountCores, CoreReachable } from '@amberite/client-runtime/servers'
import { Session } from '@amberite/client-runtime/session'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { answer, reached } from '../servers.ts'
import { AddCore } from './AddCore.ts'

const Core = Schema.Struct({ id: Schema.String, name: Schema.String })

const Message = UiSchema.TaggedEnum({
	ClickedRemove: { core: Core },
	ToggledAdd: { open: Schema.Boolean },
	ConfirmedRemove: {},
	HidConfirm: {},
	Removed: {},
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

/** Settings' Cores tab: the account's Cores, whether each is reached, and adding or removing one. */
export const CoresSettings = Html.component({
	name: 'CoresSettings',
	props: Schema.Struct({}),
	model: Schema.Struct({ removing: Schema.NullOr(Core), adding: Schema.Boolean }),
	message: Message,
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		reachable: {
			queryMany: CoreReachable,
			args: ({ queries }) =>
				(AsyncResult.getOrElse(queries.cores, () => null) ?? []).map((core) => ({
					coreId: core.id,
				})),
		},
	},
})
	.make({
		init: () => ({ removing: null, adding: false }),
		update: {
			ClickedRemove: ($, { core }) => $.evolve({ removing: core }),
			ToggledAdd: ($, { open }) => $.evolve({ adding: open }),
			ConfirmedRemove: ($) =>
				$.model.removing === null ? $.model : $.run(RemoveCore.make({ core: $.model.removing })),
			HidConfirm: ($) => $.evolve({ removing: null }),
			Removed: ($) => $.model,
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h, model) => {
			const add = Button(h, {})
				.on('click', Message.ToggledAdd({ open: true }))
				.children(PlusIcon(h), 'Add Core')
			const cores = h.queries.cores
			return h.div.class('flex flex-col gap-4').children(
				AsyncResult.isFailure(cores) &&
					h.p.attr('role', 'alert').class('m-0 text-red').children('Could not load your Cores.'),
				AsyncResult.isSuccess(cores) &&
					(cores.value === null
						? h.p.class('m-0 text-secondary').children('Sign in to add a Core.')
						: [
								h.p
									.class('m-0 text-secondary')
									.children(
										cores.value.length === 0
											? 'No Cores yet. A Core is a computer that hosts your servers.'
											: 'The computers that host servers for your account.',
									),
								h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
									cores.value.map((core) => {
										const online = reached(h.queries.reachable, core.id)
										return h.li
											.key(core.id)
											.class('flex items-center gap-4 rounded-2xl bg-bg-raised p-4')
											.children(
												h.span
													.class('grow truncate font-semibold text-contrast')
													.children(core.name),
												h.span
													.class(
														`flex items-center gap-2 ${online ? 'text-secondary' : 'text-red'}`,
													)
													.children(
														h.span
															.attr('aria-hidden', 'true')
															.class(
																`size-2 shrink-0 rounded-full ${online ? 'bg-green' : 'bg-red'}`,
															),
														online ? 'Online' : 'Offline',
													),
												Button(h, {
													type: 'outlined',
													color: 'red',
													loading: h.isRunning(RemoveCore) && model.removing?.id === core.id,
												})
													.attr('aria-label', `Remove ${core.name}`)
													.on(
														'click',
														Message.ClickedRemove({ core: { id: core.id, name: core.name } }),
													)
													.children(UnlinkIcon(h), 'Remove'),
											)
									}),
								),
								h.div.children(add),
							]),
				AddCore(h, {
					key: 'add-core',
					props: { open: model.adding },
					onEmit: { Hide: () => Message.ToggledAdd({ open: false }) },
				}),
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
		Component.provide(Layer.mergeAll(RemoveCore.layer, AccountCores.layer, CoreReachable.layer)),
	)
