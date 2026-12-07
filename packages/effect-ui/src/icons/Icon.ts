import type { Html } from 'effect/ui/html'

/**
 * An SVG file as a view function: the `<svg>` builder, ready for a caller's classes, attributes
 * and handlers, as a Vue icon component took them. Import one with `?view`, which the `svgViews`
 * Vite plugin (`./vite.ts`) turns into this:
 *
 * ```ts
 * import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
 *
 * // <PlusIcon class="size-5" aria-hidden="true" />
 * h.button(PlusIcon(h).class('size-5').attr('aria-hidden', 'true'), 'Create')
 * ```
 *
 * `@modrinth/assets` names each icon after its file (`generated-icons.ts`, `index.ts`).
 */
export type Icon = <M>(h: Html.H<M>) => Html.SvgElement<M, never, SVGSVGElement, 'svg'>
