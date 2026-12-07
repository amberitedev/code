import './ProjectCardTitle.css'

import type { Html } from 'effect/ui/html'

/** A project card's one-line title, underlined while its SmartClickable is hovered. */
export const ProjectCardTitle = <M>(
	h: Html.H<M>,
	{ title, compact = false }: { readonly title: string; readonly compact?: boolean },
) =>
	// The padding and negative margin keep the hover underline inside the box, which Firefox needs.
	h.span
		.attr('data-v-923a7761', '')
		.class(
			'project-card-title line-clamp-1 pb-[2px] mb-[-2px] break-all font-semibold text-contrast m-0 leading-none smart-clickable:underline-on-hover',
			compact ? 'text-lg' : 'text-xl',
		)
		.children(title)
