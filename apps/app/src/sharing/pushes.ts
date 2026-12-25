import type { LoadingBar } from '@amberite/contracts/engine'
import * as Option from 'effect/Option'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** A push of an instance: its owner is looking over it, or it is on its way. */
const Push = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	pushing: Schema.Boolean,
})

const Ended = Schema.Struct({
	at: Schema.Number,
	/** Null when it went through. */
	error: Schema.NullOr(Schema.String),
	/** The engine's report of the push, when it has one. */
	details: Schema.NullOr(Schema.String),
})

/** A version on its way to the share, or one that ended, which the task list keeps. */
const Upload = Schema.Struct({
	id: Schema.String,
	instanceId: Schema.String,
	instanceName: Schema.String,
	ended: Schema.NullOr(Ended),
})
export type Upload = typeof Upload.Type

const PushesValue = Schema.Struct({
	ongoing: Schema.Array(Push),
	uploads: Schema.Array(Upload),
})

const PushesMessage = UiSchema.TaggedEnum({
	Requested: { instanceId: Schema.String, instanceName: Schema.String },
	/** The review was confirmed. */
	Started: { instanceId: Schema.String },
	Finished: { instanceId: Schema.String },
	/** The push sends a new version, which servers that only follow the latest one do not need. */
	StartedUpload: { instanceId: Schema.String },
	EndedUpload: { instanceId: Schema.String, ended: Ended },
	DismissedUpload: { id: Schema.String },
	ClearedUploads: {},
})
export const {
	Requested: RequestedPush,
	Started: StartedPush,
	Finished: FinishedPush,
	StartedUpload,
	EndedUpload,
	DismissedUpload,
	ClearedUploads,
} = PushesMessage

const receives = [
	'Requested',
	'Started',
	'Finished',
	'StartedUpload',
	'EndedUpload',
	'DismissedUpload',
	'ClearedUploads',
] as const

/**
 * The pushes going on, which outlive the page or banner they were started from. Any "Push update"
 * button opens the review with `$.send(Pushes, RequestedPush({ instanceId, instanceName }))`.
 */
export const Pushes = Component.sharedKey({
	name: 'Pushes',
	schema: PushesValue,
	message: PushesMessage,
	receives,
})

/** Whether a version of the instance is on its way to its share. */
export const isUploading = ({ uploads }: typeof PushesValue.Type, instanceId: string) =>
	uploads.some((upload) => upload.instanceId === instanceId && upload.ended === null)

/** How much of the instance's upload is sent, from 0 to 1; null until some of it is. */
export const uploadedFraction = (
	bars: AsyncResult.AsyncResult<ReadonlyArray<LoadingBar>, unknown>,
	instanceId: string,
) => {
	const bar = Option.getOrUndefined(AsyncResult.value(bars))?.find(
		({ kind }) => kind._tag === 'SharedInstancePublish' && kind.instanceId === instanceId,
	)
	return bar === undefined || bar.current <= 0 ? null : Math.min(bar.current / bar.total, 0.99)
}

/** Keeps the pushes anything `view` draws starts. It adds no element; `AppPushes` runs them. */
export const ProvidePushes = Html.component({
	name: 'Pushes',
	model: Schema.Struct({ ...PushesValue.fields, nextId: Schema.Number }),
	message: PushesMessage,
	shares: {
		key: Pushes,
		value: ({ model: { ongoing, uploads } }) => ({ ongoing, uploads }),
		schema: PushesValue,
		receives,
	},
	restore: false,
}).make({
	init: () => ({ ongoing: [], uploads: [], nextId: 0 }),
	update: {
		Requested: ($, push) =>
			$.model.ongoing.some(({ instanceId }) => instanceId === push.instanceId)
				? $.model
				: $.evolve({
						ongoing: (pushes) => [
							...pushes,
							{ instanceId: push.instanceId, instanceName: push.instanceName, pushing: false },
						],
					}),
		Started: ($, { instanceId }) =>
			$.evolve({
				ongoing: (pushes) =>
					pushes.map((push) =>
						push.instanceId === instanceId ? { ...push, pushing: true } : push,
					),
			}),
		Finished: ($, { instanceId }) =>
			$.evolve({ ongoing: (pushes) => pushes.filter((push) => push.instanceId !== instanceId) }),
		StartedUpload: ($, { instanceId }) => {
			const push = $.model.ongoing.find((each) => each.instanceId === instanceId)
			return push === undefined
				? $.model
				: $.evolve({
						nextId: $.model.nextId + 1,
						uploads: [
							...$.model.uploads,
							{
								id: `push-${$.model.nextId}`,
								instanceId,
								instanceName: push.instanceName,
								ended: null,
							},
						],
					})
		},
		EndedUpload: ($, { instanceId, ended }) =>
			$.evolve({
				uploads: (uploads) =>
					uploads.map((upload) =>
						upload.instanceId === instanceId && upload.ended === null
							? { ...upload, ended }
							: upload,
					),
			}),
		DismissedUpload: ($, { id }) =>
			$.evolve({
				uploads: (uploads) => uploads.filter((upload) => upload.id !== id || upload.ended === null),
			}),
		ClearedUploads: ($) =>
			$.evolve({
				uploads: (uploads) => uploads.filter(({ ended }) => ended === null || ended.error !== null),
			}),
	},
	parts: () => ({}),
})
