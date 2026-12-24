import { Engine } from '@amberite/client-runtime/engine'
import { ShareUpdatePreview } from '@amberite/client-runtime/queries/sharing'
import { ShareVersion } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Cause from 'effect/Cause'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DiffList } from './DiffList.ts'

const messages = defineMessages({
	header: { id: 'sharing.update.header', defaultMessage: 'Update instance' },
	description: {
		id: 'sharing.update.description',
		defaultMessage: 'The owner pushed version {version}. Updating makes these changes.',
	},
	ownerDescription: {
		id: 'sharing.update.owner-description',
		defaultMessage:
			'Version {version} was pushed from another computer. Updating makes these changes. Mods and files you added here since your last push stay, and mods you turned off stay off. Your other changes that you have not pushed are replaced.',
	},
	loading: { id: 'sharing.update.loading', defaultMessage: 'Checking for updates…' },
	upToDate: { id: 'sharing.update.up-to-date', defaultMessage: 'This instance is up to date.' },
	update: { id: 'sharing.update.update', defaultMessage: 'Update' },
	cancel: { id: 'sharing.update.cancel', defaultMessage: 'Cancel' },
})

/** What applying a version answers: done, or why not. */
const Applied = UiSchema.TaggedEnum({
	Applied: {},
	FailedApply: { reason: Schema.String },
})

/** Applies a version of the instance's share to it, and answers once it is in place. */
class ApplyShareVersion extends Command.Service<ApplyShareVersion>()('sharing/ApplyShareVersion', {
	args: { instanceId: Schema.String, share: ShareVersion },
	success: Applied,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const random = yield* SecureRandom.SecureRandom
			return ({ instanceId, share }) =>
				Effect.gen(function* () {
					const runId = yield* random.uuidV4()
					yield* engine.ApplyShare({ runId, instanceId, share })
				}).pipe(
					Effect.catchTags({ RpcClientError: Effect.die }),
					Effect.match({
						onSuccess: () => Applied.Applied(),
						onFailure: (error) => Applied.FailedApply({ reason: error.message }),
					}),
				)
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

const Message = UiSchema.TaggedEnum({
	Applied: {},
	FailedApply: { reason: Schema.String },
	ClickedUpdate: {},
	Hid: {},
})

const UpdateModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * What updating an instance to its share's latest version changes, and the update. `owner` is
 * whether the share is theirs. The parent draws it while it is wanted and drops it on `Closed`.
 */
const UpdateModalNoDeps = Html.component({
	name: 'UpdateModal',
	props: Schema.Struct({ instanceId: Schema.String, owner: Schema.Boolean }),
	model: Schema.Struct({ closing: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
	message: Message,
	events: UpdateModalEvents,
	reads: { intl: I18n },
	queries: {
		preview: {
			query: ShareUpdatePreview,
			args: ({ props }) => ({ instanceId: props.instanceId }),
		},
	},
}).make({
	init: () => ({ closing: false, error: null }),
	update: {
		ClickedUpdate: ($) =>
			$.evolve({ error: null }).run(
				ApplyShareVersion.make({ instanceId: $.props.instanceId, share: { _tag: 'Latest' } }),
			),
		Hid: ($) => $.evolve({ closing: true }).emit(UpdateModalEvents.Closed()),
		Applied: ($) => $.evolve({ closing: true }).emit(UpdateModalEvents.Closed()),
		FailedApply: ($, { reason }) => $.evolve({ error: reason }),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const body = AsyncResult.match(h.queries.preview, {
			onInitial: () => h.p.class('m-0 text-secondary').children(t(messages.loading)),
			onFailure: ({ cause }) =>
				h.p.attr('role', 'alert').class('m-0 text-red').children(Cause.pretty(cause)),
			onSuccess: ({ value }) =>
				h.div.class('flex flex-col gap-4').children(
					value === null || !value.updateAvailable
						? h.p.class('m-0 text-secondary').children(t(messages.upToDate))
						: [
								h.p.class('m-0 text-secondary').children(
									t(h.props.owner ? messages.ownerDescription : messages.description, {
										version: value.latestVersion,
									}),
								),
								DiffList(h, { diffs: value.diffs, intl: h.reads.intl }),
							],
					model.error !== null &&
						h.p.attr('role', 'alert').class('m-0 text-red').children(model.error),
					h.div.class('flex justify-end gap-2').children(
						Button(h, {}).on('click', Message.Hid()).children(t(messages.cancel)),
						value !== null &&
							value.updateAvailable &&
							Button(h, {
								type: 'colored',
								color: 'brand',
								loading: h.isRunning(ApplyShareVersion),
							})
								.on('click', Message.ClickedUpdate())
								.children(DownloadIcon(h), t(messages.update)),
					),
				),
		})
		return NewModal(h, {
			props: { open: !model.closing, header: t(messages.header), maxWidth: '36rem' },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: { body },
		})
	},
})

export const UpdateModal = UpdateModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareUpdatePreview.layer, ApplyShareVersion.layer)),
)
