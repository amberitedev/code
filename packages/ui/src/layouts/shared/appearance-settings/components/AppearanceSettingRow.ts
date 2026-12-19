import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/**
 * A setting's title and description with its control on the right. `control` gets the title's id,
 * for the control's `aria-labelledby`.
 */
export const AppearanceSettingRow = <M>(
	h: Html.H<M>,
	{
		controlId,
		title,
		description,
		headingLevel = 2,
		control,
	}: {
		readonly controlId: string
		readonly title: string
		readonly description: string
		readonly headingLevel?: 2 | 3
		readonly control?: ((labelledBy: string) => View.Content<M>) | undefined
	},
) => {
	const labelledBy = `${controlId}-label`
	const heading = headingLevel === 3 ? h.h3 : h.h2
	return h.div
		.class('flex items-center justify-between gap-4')
		.children(
			h.div
				.class('min-w-0')
				.children(
					heading.id(labelledBy).class('m-0 text-lg font-semibold text-contrast').children(title),
					h.p.class('m-0 mt-1 text-secondary').children(description),
				),
			h.div.class('shrink-0').children(control?.(labelledBy)),
		)
}
