import { Transition } from '@amberite/ui/transition'
import * as Effect from 'effect/Effect'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const Rested = Mount.make('RestedOnGroup', {}, () => Effect.sleep('750 millis'))

/**
 * The dashed line around a group that would take what is held over it, with a `key` of its own per
 * group. `rested` is sent once that
 * lasted a while, such as to open a folded group.
 */
export const DropOutline = <M>(
	h: Html.H<M>,
	{
		key,
		shown,
		rested,
	}: { readonly key: string; readonly shown: boolean; readonly rested: M | undefined },
) =>
	Transition(h, {
		key,
		props: {
			enterActiveClass: 'transition-opacity duration-150 ease-out',
			enterFromClass: '!opacity-0',
			leaveActiveClass: 'transition-opacity duration-150 ease-in',
			leaveToClass: '!opacity-0',
		},
		view: (transition) =>
			h.div
				.class('contents')
				.children(
					transition.el(
						shown &&
							(rested === undefined
								? h.div.key('takes')
								: h.div.key('takes-folded').onMount(Rested({}).pipe(Mount.map(() => rested)))
							).class(
								'pointer-events-none absolute -inset-2 inset-y-0 z-20 rounded-xl border-2 border-dashed border-contrast opacity-40',
							),
					),
				),
	})
