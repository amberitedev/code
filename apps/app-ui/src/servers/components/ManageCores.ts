import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { AccountCores } from '@amberite/client-runtime/servers'
import { Session } from '@amberite/client-runtime/session'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { answer } from '../servers.ts'

const Core = Schema.Struct({ id: Schema.String, name: Schema.String })

const Message = UiSchema.TaggedEnum({
	ClickedRemove: { core: Core },
	ClickedAdd: {},
	ConfirmedRemove: {},
	HidConfirm: {},
	Removed: {},
	Failed: { title: Schema.String, message: Schema.String },
	Hid: {},
})

export const ManageCoresEvents = UiSchema.TaggedEnum({
	/** The person asked to pair another Core. */
	AddCore: {},
	/** It closed. The parent sets `open` false. */
	Hide: {},
})

/**
 * Takes a Core off the account and forgets this device's session there. Its servers stay on it,
 * out of reach until it is added again.
 */
class RemoveCore extends Command.Service<RemoveCore>()('servers/RemoveCore', {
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

/** The account's Cores: add another, or remove one. */
export const ManageCores = Html.component({
	name: 'ManageCores',
	props: Schema.Struct({ open: Schema.Boolean, cores: Schema.Array(Core) }),
	model: Schema.Struct({ removing: Schema.NullOr(Core) }),
	message: Message,
	events: ManageCoresEvents,
})
	.make({
		init: () => ({ removing: null }),
		update: {
			ClickedRemove: ($, { core }) => $.evolve({ removing: core }),
			ClickedAdd: ($) => $.emit(ManageCoresEvents.AddCore()),
			ConfirmedRemove: ($) =>
				$.model.removing === null ? $.model : $.run(RemoveCore.make({ core: $.model.removing })),
			HidConfirm: ($) => $.evolve({ removing: null }),
			Removed: ($) => $.model,
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
			Hid: ($) => $.emit(ManageCoresEvents.Hide()),
		},
		view: (h, model) =>
			h.div.children(
				NewModal(h, {
					props: { open: h.props.open, header: 'Cores', maxWidth: '36rem', width: '100%' },
					onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
					slots: {
						body: h.div.class('flex flex-col gap-4').children(
							h.p
								.class('m-0 text-secondary')
								.children('The computers that host servers for your account.'),
							h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
								h.props.cores.map((core) =>
									h.li
										.key(core.id)
										.class('flex items-center gap-4 rounded-2xl bg-bg-raised p-4')
										.children(
											h.span.class('grow truncate font-semibold text-contrast').children(core.name),
											Button(h, {
												type: 'outlined',
												color: 'red',
												loading: h.isRunning(RemoveCore) && model.removing?.id === core.id,
											})
												.on('click', Message.ClickedRemove({ core }))
												.children(UnlinkIcon(h), 'Remove'),
										),
								),
							),
							h.div
								.class('flex justify-end')
								.children(
									Button(h, {}).on('click', Message.ClickedAdd()).children(PlusIcon(h), 'Add Core'),
								),
						),
					},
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
			),
	})
	.pipe(Component.provide(RemoveCore.layer))
