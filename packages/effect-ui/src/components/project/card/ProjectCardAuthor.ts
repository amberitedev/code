import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import type { Html } from 'effect/ui/html'

import { AutoLink } from '../../base/AutoLink.ts'

export type ProjectCardAuthorDetails = {
	readonly name: string
	readonly link?: string | undefined
}

/** Author attribution line for a project card ("by <name>"). */
export const ProjectCardAuthor = <M>(
	h: Html.H<M>,
	{ author }: { readonly author: ProjectCardAuthorDetails },
) =>
	h.span
		.class('line-clamp-1 break-all text-secondary font-normal max-w-fit w-full pb-[2px] mb-[-2px]')
		.children(
			' by ',
			AutoLink(h, { to: author.link })
				.class(
					author.link &&
						'custom-focus-indicator text-inherit outline-hidden group focus-visible:text-(--color-focus-ring) smart-clickable:allow-pointer-events',
				)
				.children(
					h.span
						.class(
							'group-focus:underline group-focus:brightness-(--hover-brightness) group-hover:brightness-(--hover-brightness) group-hover:underline',
						)
						.children(author.name),
					author.link?.startsWith('http') && ExternalIcon(h).class('shrink-0 ml-1'),
				),
		)
