import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Tooltip } from '@amberite/effect-ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { byRecentlyPlayed, isInstalling } from '../instance.ts'

const messages = defineMessages({
	title: { id: 'app.quick-instance-switcher.title', defaultMessage: 'Recent instances' },
})

/** A rail button is 3rem tall, with 0.25rem between buttons. */
const ITEM_REM = 3.25
/** The most the rail shows, however tall the window. */
const MAX_SHOWN = 20

/** How many rail buttons fit in the element, each time its height changes. */
const MeasureRoom = Mount.makeStream('MeasureRailRoom', {}, (node: HTMLElement) =>
	Stream.callback<number>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const observer = new ResizeObserver(() => {
					const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
					// The divider above the instances takes 1rem and a pixel.
					Queue.offerUnsafe(queue, Math.floor((node.clientHeight - rem - 1) / (ITEM_REM * rem)))
				})
				observer.observe(node)
				return observer
			}),
			(observer) => Effect.sync(() => observer.disconnect()),
		),
	),
)

const Message = UiSchema.TaggedEnum({ MeasuredRoom: { fits: Schema.Number } })

/**
 * The nav rail's recent instances, most recently played first: as many as fit above the new
 * instance button. Each opens its instance.
 */
const QuickInstancesNoDeps = Html.component({
	name: 'QuickInstances',
	props: Schema.Struct({ activeInstanceId: Schema.NullOr(Schema.String) }),
	model: Schema.Struct({ fits: Schema.Number }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
	},
}).make({
	init: () => ({ fits: 0 }),
	update: { MeasuredRoom: ($, { fits }) => $.evolve({ fits }) },
	view: (h, model) => {
		const { instances, hidden } = h.queries
		const hiddenIds = new Set(AsyncResult.isSuccess(hidden) ? hidden.value : [])
		const recent = AsyncResult.isSuccess(instances)
			? instances.value
					.filter((instance) => !hiddenIds.has(instance.id))
					.toSorted(byRecentlyPlayed)
					.slice(0, Math.min(model.fits, MAX_SHOWN))
			: []
		// PORT: the divider below drags to choose how many show, kept per account.
		return h.div
			.class('flex min-h-0 flex-1 flex-col items-center gap-1 overflow-hidden')
			.attr('aria-label', h.reads.intl.formatMessage(messages.title))
			.onMount(MeasureRoom({}).pipe(Mount.map((fits) => Message.MeasuredRoom({ fits }))))
			.children(
				recent.length > 0 &&
					h.div
						.key('top-divider')
						.class('flex h-[calc(1rem+1px)] shrink-0 items-center justify-center')
						.children(h.div.class('h-px w-8 bg-surface-5')),
				recent.map((instance) => {
					const installed = instance.installStage === 'installed' && !isInstalling(instance)
					return Tooltip(h, {
						key: instance.id,
						text: instance.name,
						side: 'right',
						trigger: h.a
							.attrs({
								href: AppRoute.InstanceContent.href({ params: { id: instance.id } }),
								draggable: 'false',
								'aria-label': instance.name,
							})
							.class(
								'nav-button group relative flex size-12 shrink-0 items-center justify-center rounded',
								h.props.activeInstanceId === instance.id && 'nav-button--active',
							)
							.children(
								InstanceIcon(h, {
									key: `icon:${instance.id}`,
									props: {
										instanceId: instance.id,
										name: '',
										iconPath: instance.iconPath,
										size: '28px',
										class: installed
											? 'transition-all group-hover:brightness-75'
											: 'scale-[0.85] brightness-[0.25] transition-all',
									},
								}),
							),
					})
				}),
			)
	},
})

export const QuickInstances = QuickInstancesNoDeps.pipe(
	Component.provide(Layer.mergeAll(LocalInstances.layer, HiddenInstances.layer)),
)
