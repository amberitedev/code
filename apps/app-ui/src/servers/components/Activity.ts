import type { ActionEntry, ActivityPage } from '@amberite/contracts/core'
import { ServerActivity } from '@amberite/client-runtime/servers'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import * as DateTime from 'effect/DateTime'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { actionWords } from '../servers.ts'

/** Who did it: a person by name, or what acted for nobody in particular. */
const actor = (entry: ActionEntry, users: ActivityPage['users']): string => {
	switch (entry.actor._tag) {
		case 'User':
			return users[entry.actor.userId]?.username ?? 'Someone'
		case 'Cli':
			return "The Core's command line"
		case 'Schedule':
			return 'The schedule'
		case 'CrashRestart':
			return 'Crash restart'
		case 'Core':
			return 'The Core'
	}
}

/** What people and the Core did on a server, newest first. */
export const Activity = Html.component({
	name: 'Activity',
	props: Schema.Struct({ coreId: Schema.String, serverId: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: {
		activity: {
			query: ServerActivity,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) =>
			h.div.class('flex flex-col gap-4').children(
				h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Activity log'),
				AsyncResult.match(h.queries.activity, {
					onInitial: () => null,
					onFailure: () =>
						EmptyState(h, {
							type: 'no-connection',
							heading: "Can't reach this server's activity",
							description: 'Check that your Core is running, then try again.',
						}),
					onSuccess: ({ value }) =>
						value.entries.length === 0
							? EmptyState(h, {
									type: 'no-documents',
									heading: 'Nothing yet',
									description: 'What people do on this server shows here.',
								})
							: h.ul.class('m-0 flex list-none flex-col gap-1 p-0').children(
									value.entries.map((entry) =>
										h.li
											.key(String(entry.id))
											.class('flex items-center gap-4 rounded-xl bg-bg-raised px-4 py-3')
											.children(
												h.span
													.class('grow text-primary')
													.children(
														h.span
															.class('font-semibold text-contrast')
															.children(actor(entry, value.users)),
														` ${actionWords(entry.action._tag)}`,
													),
												h.span.class('shrink-0 text-sm text-secondary').children(
													DateTime.formatLocal(entry.at, {
														dateStyle: 'medium',
														timeStyle: 'short',
													}),
												),
											),
									),
								),
				}),
			),
	})
	.pipe(Component.provide(ServerActivity.layer))
