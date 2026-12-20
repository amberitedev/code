import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'

const messages = defineMessages({
	releaseSymbol: { id: 'project.versions.channel.release.symbol', defaultMessage: 'R' },
	betaSymbol: { id: 'project.versions.channel.beta.symbol', defaultMessage: 'B' },
	alphaSymbol: { id: 'project.versions.channel.alpha.symbol', defaultMessage: 'A' },
})

const sizes = {
	xs: 'text-xs w-5 h-5',
	sm: 'text-xs w-7 h-7',
	md: 'text-sm w-9 h-9',
	lg: 'text-lg w-[2.625rem] h-[2.625rem]',
}

type Options = {
	readonly intl: VIntl
	readonly channel: string
	readonly size?: keyof typeof sizes
}

const badgeClass = ({ channel, size = 'md' }: Options) => [
	'flex items-center justify-center rounded-full font-bold',
	sizes[size],
	channel === 'release'
		? 'bg-brand-highlight text-brand'
		: channel === 'beta'
			? 'bg-bg-blue text-brand-blue'
			: 'bg-bg-red text-brand-red',
]

const symbolOf = ({ intl, channel }: Options) =>
	channel === 'release'
		? intl.formatMessage(messages.releaseSymbol)
		: channel === 'beta'
			? intl.formatMessage(messages.betaSymbol)
			: channel === 'alpha'
				? intl.formatMessage(messages.alphaSymbol)
				: '?'

/** The round R, B or A badge of a version's release channel. Chain `class`es and clicks onto it. */
export const VersionChannelIndicator = <M>(h: Html.H<M>, options: Options) =>
	h.div.class(...badgeClass(options)).children(symbolOf(options))

/** The same badge as a button, which a `Tooltip` can wrap. */
export const VersionChannelButton = <M>(h: Html.H<M>, options: Options) =>
	h.button
		.attr('type', 'button')
		.class('m-0 border-0 p-0', ...badgeClass(options))
		.children(symbolOf(options))
