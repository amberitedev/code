import type { Html } from 'effect/ui/html'

import { InnerHtml } from '../../directives/html.ts'

/**
 * A project's description: `html` is `renderHighlightedString(description ?? '')` from
 * `@modrinth/utils`, the markdown rendered and sanitized as the old page did. The caller renders
 * it because `@modrinth/utils`' sources fail this package's stricter compiler options.
 */
export const ProjectPageDescription = <M>(h: Html.H<M>, { html }: { readonly html: string }) =>
	h.div.class('markdown-body').onMount(InnerHtml({ html }))
