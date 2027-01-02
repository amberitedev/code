import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import type { Html } from 'effect/ui/html'

import { Tooltip } from './Tooltip.ts'

/** A small info icon that shows `text` as soon as it is hovered or focused. */
export const InfoTip = <M>(
	h: Html.H<M>,
	{ key, text }: { readonly key: string; readonly text: string },
) =>
	Tooltip(h, {
		key,
		text,
		delay: 0,
		class: 'w-max max-w-72 !leading-snug text-left whitespace-normal',
		trigger: h.button
			.attrs({ type: 'button', 'aria-label': text })
			.class(
				'flex shrink-0 cursor-default border-0 bg-transparent p-0 text-secondary hover:text-contrast',
			)
			.children(InfoIcon(h).class('size-4').attr('aria-hidden', 'true')),
	})
