import type { Html } from 'effect/ui/html'

import { InnerHtml } from '../../directives/html.ts'

/**
 * Rendered markdown, such as a project's description: `html` is `renderHighlightedString(body)`
 * from `@amberite/shared/highlight`, which sanitizes it.
 */
export const ProjectPageDescription = <M>(h: Html.H<M>, { html }: { readonly html: string }) =>
	h.div.class('markdown-body [&_ul]:pl-5').onMount(InnerHtml({ html }))
