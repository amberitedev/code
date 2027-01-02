import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Slider } from '@amberite/ui/components/base/Slider'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { unreadReason } from '../unread.ts'
import { RefreshSystemMemory, SystemMemory } from './java.ts'

const MIN_MEMORY_MB = 512
const FIRST_SNAP_POINT_MB = 2048

/**
 * The memory an instance may use, in MB, from 512 MB to all of this computer's: `systemKiB`, as
 * `SystemMemory` gives it. Each doubling from 2 GB is marked, and a drag near one lands on it.
 */
const memorySlider = <M>(
	h: Html.H<M>,
	{
		systemKiB,
		value,
		label,
		onInput,
		onChange,
	}: {
		readonly systemKiB: number
		readonly value: number
		readonly label: string
		readonly onInput: (value: number) => M
		readonly onChange: (value: number) => M
	},
) => {
	const max = Math.floor(systemKiB / 1024)
	const snapPoints: Array<number> = []
	for (let point = FIRST_SNAP_POINT_MB; point <= max; point *= 2) snapPoints.push(point)
	return Slider(h, {
		value: Math.min(Math.max(value, MIN_MEMORY_MB), max),
		min: MIN_MEMORY_MB,
		max,
		step: 64,
		snapPoints,
		snapRange: MIN_MEMORY_MB,
		minLabel: `${MIN_MEMORY_MB} MB`,
		maxLabel: `${Number((max / 1024).toFixed(1))} GB`,
		unit: 'MB',
		label,
		onInput,
		onChange,
	})
}

const Message = UiSchema.TaggedEnum({
	Slid: { value: Schema.Number },
	Rested: { value: Schema.Number },
	ClickedRefresh: {},
})

const MemorySliderEvents = UiSchema.TaggedEnum({
	/** The memory while it drags. */
	Slid: { value: Schema.Number },
	/** The memory it came to rest on, to save. */
	Rested: { value: Schema.Number },
})

/** `memorySlider` up to this computer's memory, or a way to read that again when it failed. */
export const MemorySlider = Html.component({
	name: 'MemorySlider',
	props: Schema.Struct({ value: Schema.Number, label: Schema.String }),
	model: Schema.Null,
	message: Message,
	events: MemorySliderEvents,
	reads: { intl: I18n },
	queries: { memory: { query: SystemMemory, args: () => ({}) } },
})
	.make({
		init: () => null,
		update: {
			Slid: ($, { value }) => $.emit(MemorySliderEvents.Slid({ value })),
			Rested: ($, { value }) => $.emit(MemorySliderEvents.Rested({ value })),
			ClickedRefresh: ($) => $.run(RefreshSystemMemory.make()),
		},
		view: (h) => {
			const t = h.reads.intl.formatMessage
			const { memory } = h.queries
			if (AsyncResult.isSuccess(memory))
				return memorySlider(h, {
					systemKiB: memory.value,
					value: h.props.value,
					label: h.props.label,
					onInput: (value) => Message.Slid({ value }),
					onChange: (value) => Message.Rested({ value }),
				})
			return AsyncResult.isFailure(memory) && !AsyncResult.isWaiting(memory)
				? h.div
						.class('flex flex-col items-start gap-3')
						.children(
							unreadReason(h, memory),
							Button(h)
								.on('click', Message.ClickedRefresh())
								.children(t(commonMessages.refreshButton)),
						)
				: h.div
						.attrs({ role: 'status', 'aria-label': t(commonMessages.loadingLabel) })
						.class('h-10 rounded-lg bg-surface-3')
		},
	})
	.pipe(Component.provide(Layer.mergeAll(SystemMemory.layer, RefreshSystemMemory.layer)))
