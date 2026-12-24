import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** A push of an instance: its owner is looking over it, or it is on its way. */
const Push = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	pushing: Schema.Boolean,
})
const PushList = Schema.Array(Push)

const PushesMessage = UiSchema.TaggedEnum({
	Requested: { instanceId: Schema.String, instanceName: Schema.String },
	/** The review was confirmed. */
	Started: { instanceId: Schema.String },
	Finished: { instanceId: Schema.String },
})
export const {
	Requested: RequestedPush,
	Started: StartedPush,
	Finished: FinishedPush,
} = PushesMessage

/**
 * The pushes going on, which outlive the page or banner they were started from. Any "Push update"
 * button opens the review with `$.send(Pushes, RequestedPush({ instanceId, instanceName }))`.
 */
export const Pushes = Component.sharedKey({
	name: 'Pushes',
	schema: PushList,
	message: PushesMessage,
	receives: ['Requested', 'Started', 'Finished'],
})

/** Keeps the pushes anything `view` draws starts. It adds no element; `AppPushes` runs them. */
export const ProvidePushes = Html.component({
	name: 'Pushes',
	model: Schema.Struct({ pushes: PushList }),
	message: PushesMessage,
	shares: {
		key: Pushes,
		value: ({ model }) => model.pushes,
		schema: PushList,
		receives: ['Requested', 'Started', 'Finished'],
	},
	restore: false,
}).make({
	init: () => ({ pushes: [] }),
	update: {
		Requested: ($, push) =>
			$.model.pushes.some(({ instanceId }) => instanceId === push.instanceId)
				? $.model
				: $.evolve({
						pushes: (pushes) => [
							...pushes,
							{ instanceId: push.instanceId, instanceName: push.instanceName, pushing: false },
						],
					}),
		Started: ($, { instanceId }) =>
			$.evolve({
				pushes: (pushes) =>
					pushes.map((push) =>
						push.instanceId === instanceId ? { ...push, pushing: true } : push,
					),
			}),
		Finished: ($, { instanceId }) =>
			$.evolve({ pushes: (pushes) => pushes.filter((push) => push.instanceId !== instanceId) }),
	},
	parts: () => ({}),
})
