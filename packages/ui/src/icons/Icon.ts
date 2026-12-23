import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'

/**
 * An SVG file as a view function: the `<svg>` builder, ready for a caller's classes, attributes
 * and handlers, as a Vue icon component took them. Import one with `?view`, which the `svgViews`
 * Vite plugin (`./vite.ts`) turns into this. `@modrinth/assets` names each icon after its file.
 */
export type Icon = <M>(h: Html.H<M>) => Html.SvgElement<M, never, SVGSVGElement, 'svg'>

/** An `Icon` in a component's props. */
export const IconSchema = Schema.declare((u: unknown): u is Icon => typeof u === 'function')
