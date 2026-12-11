import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import { Effect, Schema } from 'effect'
import { Command, Component, UiSchema, View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ServerPreferencesKey } from '../../../composables/server-preferences.ts'
import { TooltipMount } from '../../../directives/tooltip.ts'
import { AddNotification } from '../../../providers/web-notifications.ts'
import { Separator } from './Separator.ts'

const ServerSubdomainLabelMessage = UiSchema.TaggedEnum({
	IgnoredOuterClick: {},
	ClickedCopy: {},
})

const CopyText = Command.make('CopySubdomain', { args: { text: Schema.String } }, ({ text }) =>
	Effect.sync(() => {
		void navigator.clipboard?.writeText(text).catch(() => {})
	}).pipe(Effect.as(Component.noop)),
)

export const ServerSubdomainLabel = Html.component({
	name: 'ServerSubdomainLabel',
	props: Schema.Struct({
		subdomain: Schema.String,
		serverId: Schema.optional(Schema.String),
		noSeparator: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({}),
	message: ServerSubdomainLabelMessage,
	reads: {
		preferences: {
			owner: ServerPreferencesKey,
			select: (_, props) => props.serverId ?? '',
		},
	},
}).make({
	init: () => ({}),
	update: {
		IgnoredOuterClick: ($) => $.model,
		ClickedCopy: ($) =>
			$.set($.model).run(
				CopyText.make({ text: `${$.props.subdomain}.modrinth.gg` }),
				AddNotification.make({
					title: 'Custom URL copied',
					text: "Your server's URL has been copied to your clipboard.",
					type: 'success',
				}),
			),
	},
	view: (h) => {
		if (!h.props.subdomain || h.reads.preferences.hideSubdomainLabel) return View.text('')

		return h.div
			.class(
				'flex min-w-0 flex-row items-center gap-2 truncate hover:cursor-pointer hover:underline',
			)
			.attr('data-subdomain-label', '')
			.onMount(TooltipMount({ text: 'Copy custom URL' }))
			.on('click', ServerSubdomainLabelMessage.IgnoredOuterClick(), { preventDefault: true })
			.children(
				!h.props.noSeparator && Separator(h),
				h.div.class('flex flex-row items-center gap-1.5').children(
					LinkIcon(h),
					h.div
						.class(
							'flex min-w-0 font-medium text-sm text-nowrap',
							h.props.subdomain && 'hover:underline',
						)
						.on('click', ServerSubdomainLabelMessage.ClickedCopy(), { preventDefault: true })
						.children(`${h.props.subdomain}.modrinth.gg `),
				),
			)
	},
})
