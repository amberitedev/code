import type { IconConfig } from '@amberite/contracts/engine'
import { getIconSymbolAsset } from '@amberite/ui/components/base/icon-editor-modal/editor-catalog'
import { iconBackgroundStyle } from '@amberite/ui/components/base/icon-editor-modal/generated-icon'
import type { Html } from 'effect/ui/html'

/** An icon made in the icon editor, filling its box; undefined without one or for an unknown symbol. */
export const drawnIcon = <M>(h: Html.H<M>, config: IconConfig | null, alt: string) => {
	const symbol = config === null ? undefined : getIconSymbolAsset(config.symbol)
	if (config === null || symbol === undefined) return undefined
	return h.div
		.class('size-full overflow-hidden')
		.style(iconBackgroundStyle(config.background))
		.children(
			h.img
				.attr('src', symbol)
				.attr('alt', alt)
				.attr('draggable', 'false')
				.class('size-full select-none object-cover'),
		)
}
