import { Engine } from '@amberite/client-runtime/engine'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { ShareUpdatePreview, WatchInstance } from '@amberite/client-runtime/queries/sharing'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { ContentDiffModal } from '@amberite/ui/layouts/shared/installation-settings/components/ContentDiffModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { enableSandbox } from '../../playing/sandbox.ts'
import { shareDiffItems } from '../share-diff.ts'
import { ShareFailed, shareFailed, shareFailedNotification } from '../share-errors.ts'
import { SandboxOffered } from './JoinShare.ts'

const messages = defineMessages({
	header: { id: 'app.modal.update-to-play.header', defaultMessage: 'Update to play' },
	updateRequired: {
		id: 'app.modal.update-to-play.update-required',
		defaultMessage: 'Update required',
	},
	description: {
		id: 'app.modal.update-to-play.update-required-description',
		defaultMessage:
			'An update is required to play <name>{name}</name>. Please update to the latest version to launch the game.',
	},
	ownerHeader: {
		id: 'app.modal.update-to-play.owner-header',
		defaultMessage: 'Update available',
	},
	ownerAdmonitionHeader: {
		id: 'app.modal.update-to-play.owner-admonition-header',
		defaultMessage: 'Pushed from another installation',
	},
	ownerDescription: {
		id: 'app.modal.update-to-play.owner-description',
		defaultMessage:
			'These changes were pushed from another Amberite installation. Unpushed changes to shared content on this installation will be replaced.',
	},
	addedLabel: {
		id: 'app.modal.update-to-play.shared-instance-added-label',
		defaultMessage: 'Added',
	},
	removedLabel: {
		id: 'app.modal.update-to-play.shared-instance-removed-label',
		defaultMessage: 'Removed',
	},
	externalWarning: {
		id: 'app.modal.update-to-play.shared-instance-unknown-files-description',
		defaultMessage:
			'This shared instance update contains files that aren’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
})

/**
 * Applies the latest version of the instance's share to it, and answers once it is in place. With
 * `sandbox` it turns the sandbox on for the instance first.
 */
export class ApplyShareVersion extends Command.Service<ApplyShareVersion>()(
	'sharing/ApplyShareVersion',
	{
		args: { instanceId: Schema.String, sandbox: Schema.Boolean },
		error: ShareFailed,
		invalidates: () => [LinkedModpackTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const random = yield* SecureRandom.SecureRandom
			return ({ instanceId, sandbox }) =>
				Effect.gen(function* () {
					if (sandbox) yield* enableSandbox(engine, instanceId)
					const runId = yield* random.uuidV4()
					yield* engine.ApplyShare({ runId, instanceId, share: { _tag: 'Latest' } })
				}).pipe(Effect.mapError(shareFailed))
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

const Message = UiSchema.TaggedEnum({
	ChangedPreview: {},
	ClickedUpdate: { sandbox: Schema.Boolean },
	Cancelled: {},
	Applied: {},
	FailedApply: { failed: ShareFailed },
})

/** `updated`: the instance now has the share's latest version. */
const UpdateModalEvents = UiSchema.TaggedEnum({ Closed: { updated: Schema.Boolean } })

/**
 * What updating the instance to its share's latest version changes, and the update. It closes at
 * the click and updates on while it stays mounted; the parent drops it on `Closed`.
 */
export const UpdateModalNoDeps = Html.component({
	name: 'UpdateModal',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({ phase: Schema.Literals(['asking', 'updating', 'closed']) }),
	message: Message,
	events: UpdateModalEvents,
	reads: { intl: I18n },
	queries: {
		instance: { query: WatchInstance, args: ({ props }) => ({ instanceId: props.instanceId }) },
		preview: {
			query: ShareUpdatePreview,
			args: ({ props }) => ({ instanceId: props.instanceId }),
			onChange: () => Message.ChangedPreview(),
		},
		sandbox: {
			query: SandboxOffered,
			args: ({ queries: { instance } }) =>
				AsyncResult.isSuccess(instance) && instance.value !== null
					? { mode: instance.value.sandbox.mode }
					: undefined,
		},
	},
}).make({
	init: () => ({ phase: 'asking' }),
	update: {
		// There is nothing to ask when the preview fails or another update got here first.
		ChangedPreview: ($) => {
			const { preview } = $.queries
			if ($.model.phase !== 'asking') return $.model
			if (AsyncResult.isSuccess(preview) && preview.value?.updateAvailable !== true)
				return $.evolve({ phase: 'closed' }).emit(UpdateModalEvents.Closed({ updated: true }))
			if (AsyncResult.isFailure(preview)) {
				const error = AsyncResult.error(preview)
				const closed = $.evolve({ phase: 'closed' }).emit(
					UpdateModalEvents.Closed({ updated: false }),
				)
				return error._tag === 'None'
					? closed
					: closed.send(
							Notifications,
							shareFailedNotification($.reads.intl, shareFailed(error.value)),
						)
			}
			return $.model
		},
		ClickedUpdate: ($, { sandbox }) =>
			$.model.phase === 'asking'
				? $.evolve({ phase: 'updating' }).run(
						ApplyShareVersion.make({
							instanceId: $.props.instanceId,
							sandbox,
						}).pipe(
							Command.match({
								onSuccess: () => Message.Applied(),
								onFailure: (failed) => Message.FailedApply({ failed }),
							}),
						),
					)
				: $.model,
		// Closing hides the modal too, which says so once more.
		Cancelled: ($) =>
			$.model.phase === 'asking'
				? $.evolve({ phase: 'closed' }).emit(UpdateModalEvents.Closed({ updated: false }))
				: $.model,
		Applied: ($) => $.evolve({ phase: 'closed' }).emit(UpdateModalEvents.Closed({ updated: true })),
		FailedApply: ($, { failed }) => {
			const { instance } = $.queries
			const owner = AsyncResult.isSuccess(instance) && isOwner(instance.value)
			return $.evolve({ phase: 'closed' })
				.send(Notifications, shareFailedNotification($.reads.intl, failed, owner))
				.emit(UpdateModalEvents.Closed({ updated: false }))
		},
	},
	view: (h, { phase }) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const { preview, sandbox } = h.queries
		const instance = AsyncResult.isSuccess(h.queries.instance) ? h.queries.instance.value : null
		const owner = isOwner(instance)
		return h.div.class('contents').children(
			instance !== null &&
				AsyncResult.isSuccess(preview) &&
				preview.value !== null &&
				ContentDiffModal<Message>(h, {
					intl,
					open: phase === 'asking',
					header: t(owner ? messages.ownerHeader : messages.header),
					admonitionHeader: t(owner ? messages.ownerAdmonitionHeader : messages.updateRequired),
					description: owner
						? t(messages.ownerDescription)
						: IntlFormatted(h, {
								intl,
								messageId: messages.description,
								values: { name: instance.name },
								tags: { name: (chunks) => h.span.class('font-medium').children(...chunks) },
							}),
					// The backend cannot tell yet whether such a file really changed.
					diffs: shareDiffItems(
						preview.value.diffs.filter(
							({ type, projectId, fileName }) =>
								!(type === 'updated' && projectId === null && fileName !== null),
						),
					),
					confirmLabel: t(commonMessages.updateButton),
					confirmIcon: DownloadIcon,
					addedLabel: t(messages.addedLabel),
					removedLabel: t(messages.removedLabel),
					showExternalWarnings: !owner,
					externalWarningDescription: t(messages.externalWarning),
					offerSandbox: AsyncResult.isSuccess(sandbox) && sandbox.value,
					onConfirm: Message.ClickedUpdate({ sandbox: false }),
					onSandbox: Message.ClickedUpdate({ sandbox: true }),
					onCancel: Message.Cancelled(),
				}),
		)
	},
})

type Message = typeof Message.Type

const isOwner = (instance: { readonly sharedInstance: { readonly role: string } | null } | null) =>
	instance?.sharedInstance?.role === 'owner'

export const UpdateModal = UpdateModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchInstance.layer,
			ShareUpdatePreview.layer,
			ApplyShareVersion.layer,
			SandboxOffered.layer,
		),
	),
)
