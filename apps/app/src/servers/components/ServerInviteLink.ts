import { activeLink, ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { Server } from '@amberite/contracts/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import illustration from '@modrinth/assets/illustrations/server-invite-friends.png?url'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inviteUrl } from '../../sharing/invite-url.ts'
import { PrepareInvites } from '../players.ts'

const messages = defineMessages({
	title: { id: 'servers.setup.onboarding.invite.title', defaultMessage: 'Invite friends to join' },
	description: {
		id: 'servers.setup.onboarding.invite.description',
		defaultMessage:
			'Share this link and they can create a shared instance with everything they need to play, managed right from your server!',
	},
	inviteLater: {
		id: 'servers.setup.onboarding.invite.invite-later',
		defaultMessage: 'Invite more players anytime from your server’s Play page.',
	},
	preparing: {
		id: 'servers.setup.onboarding.invite.preparing',
		defaultMessage: 'Preparing your invite link...',
	},
	unavailable: {
		id: 'servers.setup.onboarding.invite.unavailable',
		defaultMessage: 'Invite link unavailable',
	},
	retry: { id: 'servers.setup.onboarding.invite.retry', defaultMessage: 'Retry' },
	copied: { id: 'servers.setup.onboarding.invite.copied', defaultMessage: 'Link copied' },
	copyFailed: {
		id: 'servers.setup.onboarding.invite.copy-failed',
		defaultMessage: 'Failed to copy link',
	},
	done: { id: 'servers.setup.onboarding.invite.done', defaultMessage: 'Done' },
})

const Message = UiSchema.TaggedEnum({
	Installed: {},
	ClickedRetry: {},
	Prepared: {},
	FailedPrepare: { reason: Schema.String },
	ClickedCopy: { url: Schema.String },
	Copied: {},
	FailedCopy: {},
	EndedCopied: {},
	Hid: {},
})

const CopyInviteLink = Command.make(
	'servers/CopyInviteLink',
	{ args: { url: Schema.String } },
	({ url }) =>
		Effect.tryPromise({
			try: () => navigator.clipboard.writeText(url),
			catch: () => 'The clipboard refused it.',
		}).pipe(
			Effect.match({ onSuccess: () => Message.Copied(), onFailure: () => Message.FailedCopy() }),
		),
)

const EndCopied = Command.make('servers/EndCopiedInvite', { mode: 'switch' }, () =>
	Effect.sleep('1500 millis').pipe(Effect.as(Message.EndedCopied())),
)

const prepare = (props: { readonly coreId: string; readonly server: Server }) =>
	PrepareInvites.make({ ...props, players: 0 }).pipe(
		Command.match({
			onSuccess: () => Message.Prepared(),
			onFailure: ({ reason }) => Message.FailedPrepare({ reason }),
		}),
	)

/**
 * A link for a server that was just set up, which shares it first. The parent draws it while it is
 * wanted and drops it on `Closed`.
 */
export const ServerInviteLink = Html.component({
	name: 'ServerInviteLink',
	props: Schema.Struct({ coreId: Schema.String, server: Server }),
	model: Schema.Struct({
		error: Schema.NullOr(Schema.String),
		copying: Schema.Boolean,
		/** The link was copied at least once, so Done is the thing left to do. */
		copied: Schema.Boolean,
	}),
	message: Message,
	events: UiSchema.TaggedEnum({ Closed: {} }),
	reads: { intl: I18n },
	queries: {
		players: {
			query: ServerPlayers,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
	},
})
	.make({
		init: () => ({ error: null, copying: false, copied: false }),
		subscriptions: ({ props }) => [
			// What an uploaded pack still installs can't be shared yet.
			!props.server.installing &&
				Subscription.make('installed', null, () => Stream.succeed(Message.Installed())),
		],
		update: {
			Installed: ($) => $.run(prepare($.props)),
			ClickedRetry: ($) => $.evolve({ error: null }).run(prepare($.props)),
			Prepared: ($) => $.model,
			FailedPrepare: ($, { reason }) => $.evolve({ error: reason }),
			ClickedCopy: ($, { url }) => $.run(CopyInviteLink.make({ url })),
			Copied: ($) => $.evolve({ copying: true, copied: true }).run(EndCopied.make()),
			FailedCopy: ($) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: $.reads.intl.formatMessage(messages.copyFailed),
						},
					}),
				),
			EndedCopied: ($) => $.evolve({ copying: false }),
			Hid: ($) => $.emit({ _tag: 'Closed' }),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { players } = h.queries
			const link = AsyncResult.isSuccess(players) ? activeLink(players.value.links) : null
			const url = link === null ? null : inviteUrl(link.id)
			const copy = Button(h, { size: 'lg', disabled: url === null })
				.class('self-stretch !justify-between text-left')
				.attr('aria-label', model.copying ? t(messages.copied) : undefined)
				.children(
					h.span
						.class('min-w-0 truncate text-base font-semibold text-primary')
						.children(url ?? t(model.error === null ? messages.preparing : messages.unavailable)),
					(url === null && model.error === null
						? LoaderCircleIcon(h).class('size-5 shrink-0')
						: model.copying
							? CheckIcon(h).class('size-5 shrink-0 text-brand')
							: ClipboardCopyIcon(h).class('size-5 shrink-0 text-secondary')
					).attr('aria-hidden', 'true'),
				)
			return NewModal(h, {
				key: 'invite',
				props: {
					open: true,
					header: t(messages.title),
					hideHeader: true,
					mergeHeader: true,
					maxWidth: '448px',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div
						.class('flex flex-col gap-4')
						.children(
							h.img
								.attrs({ src: illustration, alt: '' })
								.class('mx-auto -mt-6 mb-2 h-[172px] w-[250px] object-contain'),
							h.div
								.class('flex flex-col gap-1.5')
								.children(
									h.h2
										.class('m-0 text-2xl font-semibold text-contrast')
										.children(t(messages.title)),
									h.p.class('m-0 text-base text-primary').children(t(messages.description)),
								),
							h.div
								.class('flex flex-col gap-2')
								.children(
									url === null ? copy : copy.on('click', Message.ClickedCopy({ url })),
									h.p.class('m-0 text-base text-secondary').children(t(messages.inviteLater)),
								),
							model.error !== null &&
								h.div
									.class('flex flex-wrap items-center gap-2 text-sm text-red')
									.children(
										h.span.children(model.error),
										Button(h, { size: 'sm' })
											.on('click', Message.ClickedRetry())
											.children(t(messages.retry)),
									),
						),
					actions: h.div.class('flex justify-end').children(
						Button(h, model.copied ? { type: 'colored', color: 'brand' } : {})
							.on('click', Message.Hid())
							.children(CheckIcon(h).attr('aria-hidden', 'true'), t(messages.done)),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerPlayers.layer, PrepareInvites.layer)))
