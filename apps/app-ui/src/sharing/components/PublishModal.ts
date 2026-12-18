import { Backend } from '@amberite/client-runtime/backend'
import { Engine } from '@amberite/client-runtime/engine'
import { CoreInstances, coreWithShare } from '@amberite/client-runtime/instances'
import { PublishPreview } from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/effect-ui/components/base/Checkbox'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DiffList } from './DiffList.ts'

const messages = defineMessages({
	header: { id: 'sharing.publish.header', defaultMessage: 'Push update' },
	description: {
		id: 'sharing.publish.description',
		defaultMessage: 'Your friends get these changes the next time they update.',
	},
	files: { id: 'sharing.publish.files', defaultMessage: 'Files to share' },
	blocked: { id: 'sharing.publish.blocked', defaultMessage: 'A share cannot carry this file' },
	loading: { id: 'sharing.publish.loading', defaultMessage: 'Comparing with the shared version…' },
	push: { id: 'sharing.publish.push', defaultMessage: 'Push update' },
	cancel: { id: 'sharing.publish.cancel', defaultMessage: 'Cancel' },
})

const Message = UiSchema.TaggedEnum({
	ClickedPush: {},
	ToggledFile: { path: Schema.String },
	Hid: {},
	Pushed: {},
	FailedPush: { reason: Schema.String },
})

const PublishModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** Pushes a new version of the instance's share, with the files chosen. */
export class PublishShare extends Command.Service<PublishShare>()('sharing/PublishShare', {
	args: {
		instanceId: Schema.String,
		filePaths: Schema.Array(Schema.String),
		removedPaths: Schema.Array(Schema.String),
	},
	success: Message,
	invalidates: ({ instanceId }) => [PublishPreview.entry({ instanceId })],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const context = yield* Effect.context<Backend | CoreInstances | Query.Cache>()
			return ({ instanceId, filePaths, removedPaths }) =>
				Effect.gen(function* () {
					const instances = yield* engine.WatchInstances().pipe(Stream.runHead, Effect.orDie)
					const share = Option.getOrElse(instances, () => []).find(
						(each) => each.id === instanceId,
					)?.sharedInstance
					const serverCoreId = share
						? yield* coreWithShare(share.id).pipe(Effect.provideContext(context))
						: null
					return yield* engine
						.PublishSharedInstance({ instanceId, filePaths, removedPaths, serverCoreId })
						.pipe(Effect.catchTags({ RpcClientError: Effect.die }))
				}).pipe(
					Effect.match({
						onSuccess: () => Message.Pushed(),
						onFailure: (error) => Message.FailedPush({ reason: error.message }),
					}),
				)
		}),
	)
}

/** A file is shared when the latest version has it, unless the owner toggled it. */
const isChecked = (file: { path: string; shared: boolean }, toggled: ReadonlyArray<string>) =>
	file.shared !== toggled.includes(file.path)

/** Nothing differs from the latest version and no file was toggled, so a push has nothing to add. */
const unchanged = (
	preview: {
		diffs: ReadonlyArray<unknown>
		files: ReadonlyArray<{ path: string; blocked: boolean }>
	},
	toggled: ReadonlyArray<string>,
) =>
	preview.diffs.length === 0 &&
	!preview.files.some((file) => !file.blocked && toggled.includes(file.path))

/**
 * What a push would change for the share's members, and which of the instance's own files go with
 * it. The parent draws it while it is wanted and drops it on `Closed`.
 */
export const PublishModalNoDeps = Html.component({
	name: 'PublishModal',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({
		toggled: Schema.Array(Schema.String),
		closing: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
	}),
	message: Message,
	events: PublishModalEvents,
	reads: { intl: I18n },
	queries: {
		preview: { query: PublishPreview, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => ({ toggled: [], closing: false, error: null }),
	update: {
		ToggledFile: ($, { path }) =>
			$.evolve({
				toggled: $.model.toggled.includes(path)
					? $.model.toggled.filter((each) => each !== path)
					: [...$.model.toggled, path],
			}),
		ClickedPush: ($) => {
			const preview = $.queries.preview
			if (!AsyncResult.isSuccess(preview) || preview.value === null) return $.model
			const files = preview.value.files.filter((file) => !file.blocked)
			return $.evolve({ error: null }).run(
				PublishShare.make({
					instanceId: $.props.instanceId,
					filePaths: files
						.filter((file) => !file.shared && isChecked(file, $.model.toggled))
						.map((file) => file.path),
					removedPaths: files
						.filter((file) => file.shared && !isChecked(file, $.model.toggled))
						.map((file) => file.path),
				}),
			)
		},
		Hid: ($) => $.evolve({ closing: true }).emit(PublishModalEvents.Closed()),
		Pushed: ($) => $.evolve({ closing: true }).emit(PublishModalEvents.Closed()),
		FailedPush: ($, { reason }) => $.evolve({ error: reason }),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const pushing = h.isRunning(PublishShare)
		const body = AsyncResult.match(h.queries.preview, {
			onInitial: () => h.p.class('m-0 text-secondary').children(t(messages.loading)),
			onFailure: ({ cause }) =>
				h.p.attr('role', 'alert').class('m-0 text-red').children(Cause.pretty(cause)),
			onSuccess: ({ value }) =>
				h.div.class('flex flex-col gap-4').children(
					h.p.class('m-0 text-secondary').children(t(messages.description)),
					DiffList(h, { diffs: value?.diffs ?? [], intl: h.reads.intl }),
					value !== null &&
						value.files.length > 0 &&
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.files)),
							h.div.class('flex max-h-48 flex-col gap-2 overflow-y-auto').children(
								value.files.map((file) =>
									Checkbox(h, {
										key: file.path,
										value: !file.blocked && isChecked(file, model.toggled),
										disabled: file.blocked || pushing,
										label: file.path,
										...(file.blocked ? { description: t(messages.blocked) } : {}),
										onInput: () => Message.ToggledFile({ path: file.path }),
									}),
								),
							),
						),
					model.error !== null &&
						h.p.attr('role', 'alert').class('m-0 text-red').children(model.error),
					h.div.class('flex justify-end gap-2').children(
						Button(h, {}).on('click', Message.Hid()).children(t(messages.cancel)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							loading: pushing,
							disabled: value !== null && unchanged(value, model.toggled),
						})
							.on('click', Message.ClickedPush())
							.children(UploadIcon(h), t(messages.push)),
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

export const PublishModal = PublishModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			PublishPreview.layer,
			PublishShare.layer.pipe(Layer.provide(CoreInstances.layer)),
		),
	),
)
