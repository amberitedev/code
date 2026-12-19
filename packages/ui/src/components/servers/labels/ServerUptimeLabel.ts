import { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../../floating/Tooltip.ts'
import { Separator } from './Separator.ts'

export function formatServerUptime(uptimeSeconds: number): string {
	const days = Math.floor(uptimeSeconds / (24 * 3600))
	const hours = Math.floor((uptimeSeconds % (24 * 3600)) / 3600)
	const minutes = Math.floor((uptimeSeconds % 3600) / 60)
	const seconds = uptimeSeconds % 60

	let formatted = ''
	if (days > 0) {
		formatted += `${days}d `
	}
	if (hours > 0 || days > 0) {
		formatted += `${hours}h `
	}
	formatted += `${minutes}m ${seconds}s`

	return formatted.trim()
}

export function formatVerboseServerUptime(uptimeSeconds: number): string {
	const days = Math.floor(uptimeSeconds / (24 * 3600))
	const hours = Math.floor((uptimeSeconds % (24 * 3600)) / 3600)
	const minutes = Math.floor((uptimeSeconds % 3600) / 60)
	const seconds = uptimeSeconds % 60

	let verbose = ''
	if (days > 0) {
		verbose += `${days} day${days > 1 ? 's' : ''} `
	}
	if (hours > 0) {
		verbose += `${hours} hour${hours > 1 ? 's' : ''} `
	}
	if (minutes > 0) {
		verbose += `${minutes} minute${minutes > 1 ? 's' : ''} `
	}
	verbose += `${seconds} second${seconds > 1 ? 's' : ''}`

	return verbose.trim()
}

export const ServerUptimeLabel = <M>(
	h: Html.H<M>,
	{
		uptimeSeconds,
		noSeparator,
	}: {
		readonly uptimeSeconds: number
		readonly noSeparator?: boolean
	},
) => {
	if (!uptimeSeconds && uptimeSeconds === 0) return View.text('')

	const formattedUptime = formatServerUptime(uptimeSeconds)
	const verboseUptime = formatVerboseServerUptime(uptimeSeconds)

	return Tooltip(h, {
		text: `Online for ${verboseUptime}`,
		trigger: h.button
			.attr('type', 'button')
			.class('server-action-buttons-anim flex min-w-0 cursor-default flex-row items-center gap-2')
			.attr('data-pyro-uptime', '')
			.children(
				!noSeparator && Separator(h),
				h.div
					.class('flex gap-1.5')
					.children(
						h.time
							.class('truncate text-sm font-medium')
							.attr('aria-label', verboseUptime)
							.children(formattedUptime),
					),
			),
	})
}
