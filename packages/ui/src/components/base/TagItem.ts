import type { Html } from 'effect/ui/html'

const baseClass =
	'bg-[--_bg-color,var(--color-button-bg)] text-nowrap border-[--_bg-color,var(--surface-5)] border-[1px] border-solid px-2 py-1 leading-none rounded-full font-normal text-sm inline-flex items-center gap-1 text-[--_color,var(--color-secondary)] [&>svg]:shrink-0 [&>svg]:h-4 [&>svg]:w-4'

/**
 * A small rounded tag: `TagItem(h).children(icon, 'Fabric')`. With `onClick` it is a button that
 * sends it. Color it with the `--_color` and `--_bg-color` custom properties.
 */
export function TagItem<M>(
	h: Html.H<M>,
): Html.Element<M, never, Html.EventsOf<'div'>, HTMLDivElement, 'div'>
export function TagItem<M>(
	h: Html.H<M>,
	options: { readonly onClick: M },
): Html.Element<M, never, Html.EventsOf<'button'>, HTMLButtonElement, 'button'>
export function TagItem<M>(h: Html.H<M>, options?: { readonly onClick?: M | undefined }) {
	return options?.onClick !== undefined
		? h.button
				.class(baseClass, 'transition-transform active:scale-[0.95] cursor-pointer hover:underline')
				.on('click', options.onClick)
		: h.div.class(baseClass)
}
