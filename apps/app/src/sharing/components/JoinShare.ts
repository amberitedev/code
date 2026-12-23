import { Engine } from '@amberite/client-runtime/engine'
import {
	AccessibleShares,
	JoinSource,
	ShareJoinPreview,
} from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import ArrowRightToLineIcon from '@modrinth/assets/icons/arrow-right-to-line.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Cause from 'effect/Cause'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActionFailed } from '../../playing/commands.ts'
import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	header: { id: 'sharing.join.header', defaultMessage: 'Install shared instance' },
	invitedBy: { id: 'sharing.join.invited-by', defaultMessage: 'Invited by {name}' },
	mods: { id: 'sharing.join.mods', defaultMessage: '{count, plural, one {# mod} other {# mods}}' },
	install: { id: 'sharing.join.install', defaultMessage: 'Install' },
	installAndNext: { id: 'sharing.join.install-and-next', defaultMessage: 'Install & review next' },
	skip: { id: 'sharing.join.skip', defaultMessage: 'Skip' },
	headerOfMany: {
		id: 'sharing.join.header-of-many',
		defaultMessage: 'Install shared instance ({current} of {total})',
	},
	cancel: { id: 'sharing.join.cancel', defaultMessage: 'Cancel' },
	loading: { id: 'sharing.join.loading', defaultMessage: 'Loading the shared instance…' },
	alreadyInstalled: {
		id: 'sharing.join.already-installed',
		defaultMessage: 'You already have {name} installed. Installing again makes a second copy.',
	},
	goToInstance: { id: 'sharing.join.go-to-instance', defaultMessage: 'Go to instance' },
	installAnyway: { id: 'sharing.join.install-anyway', defaultMessage: 'Install anyway' },
})

const Message = UiSchema.TaggedEnum({
	ClickedInstall: {},
	ClickedInstallAnyway: {},
	ClickedSkip: {},
	Hid: {},
	Joined: {},
	FailedJoin: { reason: Schema.String },
})

export const JoinShareEvents = UiSchema.TaggedEnum({
	/** The install started; the instance appears with it. */
	Joined: {},
	/** With `review`: the user wants it, and the parent installs it. */
	Accepted: { preview: ShareJoinPreview.success },
	/** With `review`: the user passes on this one. */
	Skipped: {},
	Closed: {},
})

/**
 * Accepts the invite and starts installing the share's latest version as a new instance. Answers
 * that instance's id.
 */
export class InstallShare extends Command.Service<InstallShare>()('sharing/InstallShare', {
	args: { source: JoinSource, preview: ShareJoinPreview.success },
	success: Schema.String,
	error: ActionFailed,
	invalidates: () => [AccessibleShares],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const random = yield* SecureRandom.SecureRandom
			return ({ source, preview }) =>
				Effect.gen(function* () {
					const { sharedInstanceId } = preview
					const instanceId = `local:${yield* random.uuidV4()}`
					yield* JoinSource.match(source, {
						Link: ({ inviteId }) =>
							engine.AcceptSharedInstanceInvite({ sharedInstanceId, inviteId }),
						Pending: () => engine.AcceptPendingSharedInstanceInvite({ sharedInstanceId }),
						Joined: () => Effect.void,
					})
					yield* engine.CreateSharedInstanceDiscard({
						instanceId,
						sharedInstanceId,
						name: preview.name,
						managerId: preview.managerId,
						serverManagerName: preview.serverManagerName,
						serverManagerIconUrl: preview.serverManagerIconUrl,
						instanceIconUrl: preview.instanceIconUrl,
						instanceIconConfig: preview.instanceIconConfig,
					})
					return instanceId
				}).pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

/**
 * Joining a share from an invite: what it would install, or that the user has it already, then
 * the install. The parent draws it while it is wanted and drops it on `Closed`.
 */
const JoinShareNoDeps = Html.component({
	name: 'JoinShare',
	props: Schema.Struct({
		source: JoinSource,
		/** Which of how many shares this is, for a parent that takes the answer and installs. */
		review: Schema.optional(Schema.Struct({ current: Schema.Number, total: Schema.Number })),
	}),
	model: Schema.Struct({
		installAnyway: Schema.Boolean,
		closing: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
	}),
	message: Message,
	events: JoinShareEvents,
	reads: { intl: I18n },
	queries: {
		preview: { query: ShareJoinPreview, args: ({ props }) => ({ source: props.source }) },
	},
}).make({
	init: () => ({ installAnyway: false, closing: false, error: null }),
	update: {
		ClickedInstall: ($) => {
			const preview = $.queries.preview
			if (!AsyncResult.isSuccess(preview)) return $.model
			if ($.props.review !== undefined)
				return $.emit(JoinShareEvents.Accepted({ preview: preview.value }))
			return $.evolve({ error: null }).run(
				InstallShare.make({ source: $.props.source, preview: preview.value }).pipe(
					Command.match({
						onSuccess: () => Message.Joined(),
						onFailure: ({ reason }) => Message.FailedJoin({ reason }),
					}),
				),
			)
		},
		ClickedSkip: ($) => $.emit(JoinShareEvents.Skipped()),
		ClickedInstallAnyway: ($) => $.evolve({ installAnyway: true }),
		Hid: ($) => $.evolve({ closing: true }).emit(JoinShareEvents.Closed()),
		Joined: ($) =>
			$.evolve({ closing: true }).emit(JoinShareEvents.Joined()).emit(JoinShareEvents.Closed()),
		FailedJoin: ($, { reason }) => $.evolve({ error: reason }),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const installing = h.isRunning(InstallShare)
		const { review } = h.props
		const many = review !== undefined && review.total > 1
		const skip =
			many &&
			Button(h, { type: 'outlined' })
				.on('click', Message.ClickedSkip())
				.children(ArrowRightToLineIcon(h).attr('aria-hidden', 'true'), t(messages.skip))
		const body = AsyncResult.match(h.queries.preview, {
			onInitial: () => h.p.class('m-0 text-secondary').children(t(messages.loading)),
			onFailure: ({ cause }) =>
				h.div
					.class('flex flex-col gap-4')
					.children(
						h.p.attr('role', 'alert').class('m-0 text-red').children(Cause.pretty(cause)),
						many && h.div.class('flex justify-end').children(skip),
					),
			onSuccess: ({ value }) =>
				value.installed !== null && !model.installAnyway
					? h.div.class('flex flex-col gap-4').children(
							h.p
								.class('m-0')
								.children(t(messages.alreadyInstalled, { name: value.installed.name })),
							h.div.class('flex justify-end gap-2').children(
								Button(h, {})
									.on('click', Message.ClickedInstallAnyway())
									.children(t(messages.installAnyway)),
								h.a
									.attr(
										'href',
										AppRoute.InstanceContent.href({ params: { id: value.installed.id } }),
									)
									.class('btn btn-primary no-underline')
									.on('click', Message.Hid())
									.children(t(messages.goToInstance)),
							),
						)
					: h.div.class('flex flex-col gap-4').children(
							h.div.class('flex flex-col gap-1').children(
								h.span.class('text-lg font-semibold text-contrast').children(value.name),
								h.span
									.class('text-secondary')
									.children(
										`${value.loader} ${value.gameVersion} · ${t(messages.mods, { count: value.modCount })}`,
									),
								value.inviter !== null &&
									h.span.class('flex items-center gap-2 text-secondary').children(
										UserAvatar(h, {
											key: 'inviter',
											src: value.inviter.avatar,
											size: '20px',
										}),
										t(messages.invitedBy, { name: value.inviter.name }),
									),
							),
							model.error !== null &&
								h.p.attr('role', 'alert').class('m-0 text-red').children(model.error),
							h.div.class('flex justify-end gap-2').children(
								skip || Button(h, {}).on('click', Message.Hid()).children(t(messages.cancel)),
								Button(h, { type: 'colored', color: 'brand', loading: installing })
									.on('click', Message.ClickedInstall())
									.children(
										DownloadIcon(h),
										t(
											many && review.current < review.total
												? messages.installAndNext
												: messages.install,
										),
									),
							),
						),
		})
		return NewModal(h, {
			props: {
				open: !model.closing,
				header: many ? t(messages.headerOfMany, review) : t(messages.header),
				maxWidth: '32rem',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: { body },
		})
	},
})

export const JoinShare = JoinShareNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareJoinPreview.layer, InstallShare.layer)),
)
