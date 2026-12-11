import './ProjectBackgroundGradient.css'

import type { Html } from 'effect/ui/html'

const toHex = (value: number) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0')

const decimalToHexColor = (decimal: number) =>
	`#${toHex((decimal >> 16) & 255)}${toHex((decimal >> 8) & 255)}${toHex(decimal & 255)}`

/** A faint wash of the project's color behind the top of its page. */
export const ProjectBackgroundGradient = <M>(
	h: Html.H<M>,
	{ project }: { readonly project: { readonly body: string; readonly color: number } },
) => h.div.attr('data-v-0e8e9edc', '').style({ '--_color': decimalToHexColor(project.color) })
