import type { Html } from 'effect/ui/html'

/** An icon and a value side by side: `StatItem(h).children(icon, '12 online')`. */
export const StatItem = <M>(h: Html.H<M>) => h.div.class('flex items-center gap-1')
