import type { Action, ActionEntry, ActivityPage } from '@amberite/contracts/core'
import { ServerActivity } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { FilterPills } from '@amberite/effect-ui/components/base/FilterPills'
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

/** The kinds of action a filter pill stands for, by the label it shows. */
const kinds = {
	Power: [
		'ServerStarted',
		'ServerStopped',
		'ServerRestarted',
		'ServerKilled',
		'ServerCrashed',
		'ServerFrozen',
	],
	Console: ['ConsoleCommandExecuted'],
	Backups: [
		'BackupCreated',
		'BackupRestored',
		'BackupDeleted',
		'BackupRenamed',
		'BackupDownloaded',
		'BackupFailed',
	],
	Players: ['PlayerJoined', 'PlayerLeft'],
	Changes: [
		'ServerCreated',
		'SettingsChanged',
		'ContentChanged',
		'EulaAccepted',
		'WorldDownloaded',
	],
} satisfies Record<string, ReadonlyArray<Action['_tag']>>

type Kind = keyof typeof kinds

const isKind = (id: string): id is Kind => Object.hasOwn(kinds, id)

const Message = UiSchema.TaggedEnum({
	PickedKinds: { kinds: Schema.Array(Schema.String) },
	PickedUsers: { users: Schema.Array(Schema.String) },
	ClickedMore: {},
})

/** What people and the Core did on a server, newest first, narrowed by kind and person. */
export const Activity = Html.component({
	name: 'Activity',
	props: Schema.Struct({ coreId: Schema.String, serverId: Schema.String }),
	model: Schema.Struct({
		kinds: Schema.Array(Schema.String),
		users: Schema.Array(Schema.String),
	}),
	message: Message,
	queries: {
		activity: {
			query: ServerActivity,
			args: ({ props, model }) => ({
				coreId: props.coreId,
				serverId: props.serverId,
				actions:
					model.kinds.length === 0 ? null : model.kinds.filter(isKind).flatMap((id) => kinds[id]),
				users: model.users.length === 0 ? null : model.users,
			}),
		},
	},
})
	.make({
		init: () => ({ kinds: [], users: [] }),
		update: {
			PickedKinds: ($, { kinds }) => $.set({ ...$.model, kinds }),
			PickedUsers: ($, { users }) => $.set({ ...$.model, users }),
			ClickedMore: ($) => $.loadMore('activity'),
		},
		view: (h, model) => {
			const loaded = AsyncResult.isSuccess(h.queries.activity) ? h.queries.activity.value : null
			const users = Object.fromEntries(
				(loaded?.pages ?? []).flatMap((page) => Object.entries(page.users)),
			)
			const people = Object.entries(users).map(([id, user]) => ({ id, label: user.username }))
			const filtered = model.kinds.length > 0 || model.users.length > 0
			return h.div.class('flex flex-col gap-4').children(
				h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Activity log'),
				FilterPills(h, {
					value: model.kinds,
					options: Object.keys(kinds).map((id) => ({ id, label: id })),
					onInput: (kinds) => Message.PickedKinds({ kinds }),
				}),
				people.length > 1 || model.users.length > 0
					? FilterPills(h, {
							value: model.users,
							options: people,
							onInput: (users) => Message.PickedUsers({ users }),
							all: ' Everyone ',
						})
					: null,
				AsyncResult.match(h.queries.activity, {
					onInitial: () => null,
					onFailure: () =>
						EmptyState(h, {
							type: 'no-connection',
							heading: "Can't reach this server's activity",
							description: 'Check that your Core is running, then try again.',
						}),
					onSuccess: ({ value }) =>
						value.items.length === 0
							? EmptyState(h, {
									type: 'no-documents',
									heading: filtered ? 'Nothing matches' : 'Nothing yet',
									description: filtered
										? 'Nothing on this server matches these filters.'
										: 'What people do on this server shows here.',
								})
							: h.div.class('flex flex-col gap-4').children(
									h.ul.class('m-0 flex list-none flex-col gap-1 p-0').children(
										value.items.map((entry) =>
											h.li
												.key(String(entry.id))
												.class('flex items-center gap-4 rounded-xl bg-bg-raised px-4 py-3')
												.children(
													h.span
														.class('grow text-primary')
														.children(
															h.span
																.class('font-semibold text-contrast')
																.children(actor(entry, users)),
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
									value.more._tag === 'End'
										? null
										: h.div.class('flex flex-col items-center gap-2').children(
												value.more._tag === 'Failed'
													? h.p
															.class('m-0 text-sm text-red')
															.attr('role', 'alert')
															.children("Couldn't load more. Try again.")
													: null,
												Button(h, { loading: value.more._tag === 'Loading' })
													.on('click', Message.ClickedMore())
													.children('Load more'),
											),
								),
				}),
			)
		},
	})
	.pipe(Component.provide(ServerActivity.layer))
