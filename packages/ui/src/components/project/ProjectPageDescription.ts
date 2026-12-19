import type { Html } from 'effect/ui/html'

import { InnerHtml } from '../../directives/html.ts'

/**
 * A project's description: `html` is `renderString(description ?? '')` from
 * `@amberite/shared/markdown`, the markdown rendered and sanitized as the old page did.
 */
export const ProjectPageDescription = <M>(h: Html.H<M>, { html }: { readonly html: string }) =>
	h.div.class('markdown-body').onMount(InnerHtml({ html }))
