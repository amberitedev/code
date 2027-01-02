import './Activity.css'

import type { Action, ActionEntry, ActivityUser } from '@amberite/contracts/core'
import { ServerActivity, ServerBackups } from '@amberite/client-runtime/servers'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import {
	DropdownFilterBar,
	type DropdownFilterCategory,
} from '@amberite/ui/components/base/DropdownFilterBar'
import { Table } from '@amberite/ui/components/base/Table'
import { TimeFrame, TimeFramePicker } from '@amberite/ui/components/base/TimeFramePicker'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import PowerIcon from '@modrinth/assets/icons/power.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inOrder, timeFrameBounds } from '../activity.ts'
import { activityEvent } from './ActivityEvent.ts'

const messages = defineMessages({
	title: { id: 'servers.access-page.activity-log-title', defaultMessage: 'Activity log' },
	addFilter: { id: 'servers.access-page.activity-log-filter.add', defaultMessage: 'Add filter' },
	clearFilters: {
		id: 'servers.access-page.activity-log-filter.clear',
		defaultMessage: 'Clear filters',
	},
	emptyFilterOptions: {
		id: 'servers.access-page.activity-log-filter.empty-options',
		defaultMessage: 'No options available.',
	},
	emptyFilterSearch: {
		id: 'servers.access-page.activity-log-filter.empty-search',
		defaultMessage: 'No options found.',
	},
	searchActions: {
		id: 'servers.access-page.activity-log-filter.action-types-search',
		defaultMessage: 'Search actions...',
	},
	loadFailed: {
		id: 'servers.access-page.notification.activity-load-failed.title',
		defaultMessage: 'Activity could not be loaded',
	},
	loadFailedText: {
		id: 'servers.access-page.notification.load-failed.text',
		defaultMessage: 'Refresh the page to try again.',
	},
	moreFailed: {
		id: 'servers.access-page.activity-more-failed',
		defaultMessage: "Couldn't load more. Try again.",
	},
	loadMore: { id: 'servers.access-page.activity-load-more', defaultMessage: 'Load more' },
	user: { id: 'servers.audit-log.column.user', defaultMessage: 'User' },
	actions: { id: 'servers.audit-log.column.event', defaultMessage: 'Actions' },
	time: { id: 'servers.audit-log.column.time', defaultMessage: 'Time' },
	noMatch: { id: 'servers.audit-log.empty', defaultMessage: 'No activity matches your filters.' },
	noActivity: {
		id: 'servers.audit-log.empty.no-activity',
		defaultMessage: 'Perform an action on your server and you will see it here!',
	},
	avatarAlt: {
		id: 'servers.audit-log.user-avatar-alt',
		defaultMessage: "{username}'s avatar",
	},
	serverGroup: {
		id: 'servers.access-page.activity-log-filter.action-group.server',
		defaultMessage: 'Server',
	},
	powerGroup: {
		id: 'servers.access-page.activity-log-filter.action-group.power-console',
		defaultMessage: 'Power and console',
	},
	backupsGroup: {
		id: 'servers.access-page.activity-log-filter.action-group.backups',
		defaultMessage: 'Backups',
	},
	serverCreated: {
		id: 'servers.access-page.activity-log-filter.action.server-created',
		defaultMessage: 'Created server',
	},
	contentChanged: {
		id: 'servers.access-page.activity-log-filter.action.content-changed',
		defaultMessage: 'Changed content',
	},
	settingsChanged: {
		id: 'servers.access-page.activity-log-filter.action.settings-changed',
		defaultMessage: 'Changed settings',
	},
	serverStarted: {
		id: 'servers.access-page.activity-log-filter.action.server-started',
		defaultMessage: 'Started server',
	},
	serverStopped: {
		id: 'servers.access-page.activity-log-filter.action.server-stopped',
		defaultMessage: 'Stopped server',
	},
	serverRestarted: {
		id: 'servers.access-page.activity-log-filter.action.server-restarted',
		defaultMessage: 'Restarted server',
	},
	serverKilled: {
		id: 'servers.access-page.activity-log-filter.action.server-killed',
		defaultMessage: 'Killed server',
	},
	commandExecuted: {
		id: 'servers.access-page.activity-log-filter.action.console-command-executed',
		defaultMessage: 'Ran console command',
	},
	backupCreated: {
		id: 'servers.access-page.activity-log-filter.action.backup-created',
		defaultMessage: 'Created backup',
	},
	backupRenamed: {
		id: 'servers.access-page.activity-log-filter.action.backup-renamed',
		defaultMessage: 'Renamed backup',
	},
	backupRestored: {
		id: 'servers.access-page.activity-log-filter.action.backup-restored',
		defaultMessage: 'Restored backup',
	},
	backupDeleted: {
		id: 'servers.access-page.activity-log-filter.action.backup-deleted',
		defaultMessage: 'Deleted backup',
	},
	backupDownloaded: {
		id: 'servers.access-page.activity-log-filter.action.backup-downloaded',
		defaultMessage: 'Downloaded backup',
	},
	worldDownloaded: {
		id: 'servers.access-page.activity-log-filter.action.world-downloaded',
		defaultMessage: 'Downloaded world',
	},
	usersGroup: {
		id: 'servers.access-page.activity-log-filter.action-group.users',
		defaultMessage: 'Users and invites',
	},
	whitelistTurnedOn: {
		id: 'servers.access-page.activity-log-filter.action.whitelist-turned-on',
		defaultMessage: 'Turned on whitelist',
	},
	whitelistTurnedOff: {
		id: 'servers.access-page.activity-log-filter.action.whitelist-turned-off',
		defaultMessage: 'Turned off whitelist',
	},
	playerAllowed: {
		id: 'servers.access-page.activity-log-filter.action.player-allowed',
		defaultMessage: 'Added to whitelist',
	},
	playerDisallowed: {
		id: 'servers.access-page.activity-log-filter.action.user-removed',
		defaultMessage: 'Revoked access',
	},
	playerBanned: {
		id: 'servers.access-page.activity-log-filter.action.player-banned',
		defaultMessage: 'Banned player',
	},
	playerUnbanned: {
		id: 'servers.access-page.activity-log-filter.action.player-unbanned',
		defaultMessage: 'Unbanned player',
	},
	operatorAdded: {
		id: 'servers.access-page.activity-log-filter.action.operator-added',
		defaultMessage: 'Made operator',
	},
	operatorRemoved: {
		id: 'servers.access-page.activity-log-filter.action.operator-removed',
		defaultMessage: 'Removed operator',
	},
})

type Tag = Action['_tag']

/** What the Actions filter offers, under its headings. */
const actionGroups = [
	{
		key: 'server',
		label: messages.serverGroup,
		icon: ServerIcon,
		actions: [
			['ServerCreated', messages.serverCreated],
			['ContentChanged', messages.contentChanged],
			['SettingsChanged', messages.settingsChanged],
		],
	},
	{
		key: 'power-console',
		label: messages.powerGroup,
		icon: PowerIcon,
		actions: [
			['ServerStarted', messages.serverStarted],
			['ServerStopped', messages.serverStopped],
			['ServerRestarted', messages.serverRestarted],
			['ServerKilled', messages.serverKilled],
			['ConsoleCommandExecuted', messages.commandExecuted],
		],
	},
	{
		key: 'users',
		label: messages.usersGroup,
		icon: UsersIcon,
		actions: [
			['WhitelistTurnedOn', messages.whitelistTurnedOn],
			['WhitelistTurnedOff', messages.whitelistTurnedOff],
			['PlayerAllowed', messages.playerAllowed],
			['PlayerDisallowed', messages.playerDisallowed],
			['PlayerBanned', messages.playerBanned],
			['PlayerUnbanned', messages.playerUnbanned],
			['OperatorAdded', messages.operatorAdded],
			['OperatorRemoved', messages.operatorRemoved],
		],
	},
	{
		key: 'backups',
		label: messages.backupsGroup,
		icon: DatabaseBackupIcon,
		actions: [
			['BackupCreated', messages.backupCreated],
			['BackupRenamed', messages.backupRenamed],
			['BackupRestored', messages.backupRestored],
			['BackupDeleted', messages.backupDeleted],
			['BackupDownloaded', messages.backupDownloaded],
			['WorldDownloaded', messages.worldDownloaded],
		],
	},
] satisfies ReadonlyArray<{
	readonly key: string
	readonly label: unknown
	readonly icon: unknown
	readonly actions: ReadonlyArray<readonly [Tag, unknown]>
}>

const Person = Schema.Struct({ id: Schema.String, name: Schema.String })
type Person = typeof Person.Type

const Order = Schema.Literals(['asc', 'desc'])

const Message = UiSchema.TaggedEnum({
	PickedTimeFrame: { value: TimeFrame },
	Filtered: { key: Schema.String, values: Schema.Array(Schema.String) },
	ClearedFilters: {},
	Sorted: { order: Order },
	NearedEnd: {},
	Loaded: { people: Schema.Array(Person) },
	FailedLoad: { reason: Schema.NullOr(Schema.String) },
})

const Model = Schema.Struct({
	timeFrame: TimeFrame,
	/** When it starts and ends, fixed as it is picked: "the last hour" must not move between pages. */
	from: Schema.NullOr(Schema.DateTimeUtc),
	to: Schema.NullOr(Schema.DateTimeUtc),
	actions: Schema.Array(Schema.String),
	users: Schema.Array(Schema.String),
	order: Order,
	/** Everyone the log named so far. A narrowed page names only those picked. */
	people: Schema.Array(Person),
	/** A filter changed and what it matches is not here yet. */
	filtering: Schema.Boolean,
	/** The load failure was told once. */
	warned: Schema.Boolean,
})

const bounds = (value: TimeFrame) =>
	timeFrameBounds(
		value,
		DateTime.makeZonedUnsafe(DateTime.nowUnsafe(), { timeZone: DateTime.zoneMakeLocal() }),
	)

/** Ends once the end of the list is within 400px of the page's visible part. */
export const NearEnd = Mount.make('ActivityNearEnd', {}, (element: HTMLElement) =>
	Effect.callback<void>((resume) => {
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some(({ isIntersecting }) => isIntersecting)) return
				observer.disconnect()
				resume(Effect.void)
			},
			{ root: element.closest('[data-overlayscrollbars-viewport]'), rootMargin: '400px 0px' },
		)
		observer.observe(element)
		return Effect.sync(() => observer.disconnect())
	}),
)

/** Who did it. Only people and `core-cli` are in the log. */
const actorOf = (entry: ActionEntry, users: Readonly<Record<string, ActivityUser>>) => {
	if (entry.actor._tag !== 'User') return { name: 'Core CLI', avatarUrl: null }
	const user = users[entry.actor.userId]
	return {
		name: user?.username ?? entry.actor.userId,
		avatarUrl: user?.avatarUrl ?? null,
	}
}

/**
 * What people did on a server, as Modrinth's activity log: by time, narrowed by when, who and what.
 * With more than one server each entry names its own.
 */
export const Activity = Html.component({
	name: 'Activity',
	props: Schema.Struct({
		servers: Schema.Array(
			Schema.Struct({ coreId: Schema.String, serverId: Schema.String, name: Schema.String }),
		),
		/** A table at any width, as beside the console, instead of cards in a narrow place. */
		alwaysTable: Schema.optional(Schema.Boolean),
	}),
	model: Model,
	message: Message,
	reads: { intl: I18n },
	queries: {
		activity: {
			query: ServerActivity,
			args: ({ props, model }) => ({
				servers: props.servers.map(({ coreId, serverId }) => ({ coreId, serverId })),
				actions: model.actions.length === 0 ? null : model.actions,
				users: model.users.length === 0 ? null : model.users,
				from: model.from,
				to: model.to,
				order: model.order,
			}),
			onChange: (result) =>
				AsyncResult.isFailure(result)
					? Message.FailedLoad({
							reason: Option.match(AsyncResult.error(result), {
								onNone: () => null,
								onSome: (error) => error.message,
							}),
						})
					: AsyncResult.isSuccess(result) && !result.waiting
						? Message.Loaded({
								people: result.value.pages.flatMap((page) =>
									Object.entries(page.users).map(([id, user]) => ({ id, name: user.username })),
								),
							})
						: undefined,
		},
		backups: {
			queryMany: ServerBackups,
			args: ({ props }) => props.servers.map(({ coreId, serverId }) => ({ coreId, serverId })),
		},
	},
})
	.make({
		init: () => {
			const timeFrame = TimeFrame.make({ _tag: 'Preset', preset: 'last_7_days' })
			return {
				timeFrame,
				...bounds(timeFrame),
				actions: [],
				users: [],
				order: 'desc' as const,
				people: [],
				filtering: false,
				warned: false,
			}
		},
		update: {
			PickedTimeFrame: ($, { value }) =>
				$.evolve({ timeFrame: value, ...bounds(value), filtering: true }),
			Filtered: ($, { key, values }) =>
				$.evolve({ [key === 'users' ? 'users' : 'actions']: values, filtering: true }),
			ClearedFilters: ($) => $.evolve({ actions: [], users: [], filtering: true }),
			Sorted: ($, { order }) => $.evolve({ order, filtering: false }),
			NearedEnd: ($) => $.loadMore('activity'),
			Loaded: ($, { people }) => {
				const known = new Map($.model.people.map((person) => [person.id, person]))
				for (const person of people) known.set(person.id, person)
				return $.evolve({
					people: [...known.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
					filtering: false,
					warned: false,
				})
			},
			FailedLoad: ($, { reason }) => {
				if ($.model.warned) return $.evolve({ filtering: false })
				return $.evolve({ filtering: false, warned: true }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.loadFailed),
							text: reason ?? $.reads.intl.formatMessage(messages.loadFailedText),
							type: 'error',
						},
					}),
				)
			},
		},
		view: (h, model) => {
			const { servers, alwaysTable = false } = h.props
			const serverNames = new Map(servers.map(({ serverId, name }) => [serverId, name]))
			const intl = h.reads.intl
			const t = intl.formatMessage
			const ago = useRelativeTime(intl)
			const date = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
			const result = h.queries.activity
			const failed = AsyncResult.isFailure(result)
			const loaded = AsyncResult.isSuccess(result)
				? result.value
				: failed
					? Option.getOrUndefined(result.previousSuccess)?.value
					: undefined
			const users: Record<string, ActivityUser> = Object.fromEntries(
				(loaded?.pages ?? []).flatMap((page) => Object.entries(page.users)),
			)
			const backups = new Map(
				h.queries.backups.flatMap(({ result }) =>
					AsyncResult.isSuccess(result)
						? result.value.backups.map((backup) => [backup.id, backup.name] as const)
						: [],
				),
			)
			const entries = inOrder(loaded?.items ?? [], model.order)
			const more = loaded?.more._tag
			const loadingFilter = model.filtering && result.waiting
			const narrowed =
				model.actions.length > 0 ||
				model.users.length > 0 ||
				model.timeFrame._tag !== 'Preset' ||
				model.timeFrame.preset !== 'all_time'

			const categories: ReadonlyArray<DropdownFilterCategory> = [
				{
					key: 'users',
					label: t(messages.user),
					options: model.people.map(({ id, name }) => ({ value: id, label: name })),
				},
				{
					key: 'actions',
					label: t(messages.actions),
					searchable: true,
					searchPlaceholder: t(messages.searchActions),
					width: '22rem',
					sections: actionGroups.map(({ key, label, icon }) => ({ key, label: t(label), icon })),
					options: actionGroups.flatMap(({ key, actions }) =>
						actions.map(([tag, label]) => ({ value: tag, label: t(label), section: key })),
					),
				},
			]

			const user = (entry: ActionEntry, key: string, size: string) => {
				const { name, avatarUrl } = actorOf(entry, users)
				return Tooltip(h, {
					key: `${key}-name`,
					text: name,
					trigger: h.a
						.class('inline-flex min-w-0 max-w-full cursor-default items-center gap-2 text-primary')
						.children(
							Avatar(h, {
								key,
								props: {
									src: avatarUrl,
									alt: t(messages.avatarAlt, { username: name }),
									tintBy: name,
									size,
									circle: true,
									noShadow: true,
								},
							}),
							h.span.class('min-w-0 truncate font-medium').children(name),
						),
				})
			}
			const event = (entry: ActionEntry, key: string) =>
				activityEvent(h, {
					key,
					action: entry.action,
					serverId: entry.serverId ?? '',
					backups,
					intl,
					...(servers.length > 1 && entry.serverId !== null
						? { server: serverNames.get(entry.serverId) }
						: {}),
				})
			const time = (entry: ActionEntry, key: string) => {
				const at = DateTime.toEpochMillis(entry.at)
				return Tooltip(h, {
					key: `${key}-time`,
					text: date(at),
					trigger: h.a
						.class('min-w-0 cursor-default truncate whitespace-nowrap text-inherit')
						.children(ago(at)),
				})
			}

			const table = () =>
				h.div.class('audit-log-table', !alwaysTable && 'hidden @[800px]:block').children(
					Table<typeof Message.Type, 'user' | 'event' | 'time', { id: string; entry: ActionEntry }>(
						h,
						{
							columns: [
								{ key: 'user', label: t(messages.user), width: '26%' },
								{ key: 'event', label: t(messages.actions), width: alwaysTable ? '50%' : '58%' },
								{
									key: 'time',
									label: t(messages.time),
									align: 'right',
									enableSorting: true,
									width: alwaysTable ? '24%' : '16%',
								},
							],
							data: entries.map((entry) => ({ id: `${entry.serverId}-${entry.id}`, entry })),
							sortColumn: 'time',
							sortDirection: model.order,
							onSort: (_, order) => Message.Sorted({ order }),
							cells: {
								user: ({ row }) => [user(row.entry, `row-${row.id}`, '22px')],
								event: ({ row }) => [event(row.entry, `row-${row.id}`)],
								time: ({ row }) => [time(row.entry, `row-${row.id}`)],
							},
						},
					),
				)

			const cards = () =>
				h.div.class('flex flex-col gap-3 @[800px]:hidden').children(
					entries.map((entry) =>
						h.div
							.key(`${entry.serverId}-${entry.id}`)
							.class('card-surface flex min-w-0 flex-col items-start gap-3 bg-surface-2 p-4')
							.children(
								user(entry, `card-${entry.serverId}-${entry.id}`, '24px'),
								h.div
									.class('flex min-w-0 max-w-full flex-col gap-1')
									.children(
										h.span
											.class('text-sm font-semibold text-secondary')
											.children(t(messages.actions)),
										event(entry, `card-${entry.serverId}-${entry.id}`),
									),
								h.div
									.class('grid w-full grid-cols-2 gap-3')
									.children(
										h.div
											.class('flex min-w-0 flex-col gap-1')
											.children(
												h.span
													.class('text-sm font-semibold text-secondary')
													.children(t(messages.time)),
												time(entry, `card-${entry.serverId}-${entry.id}`),
											),
									),
							),
					),
				)

			const empty = () =>
				h.div
					.class('card-surface overflow-hidden bg-transparent')
					.children(
						h.div
							.class(
								'hidden h-14 grid-cols-[26%_58%_16%] items-center bg-surface-3 font-semibold text-secondary @[800px]:grid',
							)
							.children(
								h.div.class('pl-4 pr-2').children(t(messages.user)),
								h.div.class('px-2').children(t(messages.actions)),
								h.div.class('pl-2 pr-4 text-right').children(t(messages.time)),
							),
						h.div
							.class(
								'min-h-[88px] border-0 border-solid border-surface-4 bg-surface-2 px-4 py-8 text-center text-secondary @[800px]:border-t',
							)
							.children(
								failed
									? t(messages.loadFailed)
									: loaded === undefined
										? null
										: t(narrowed ? messages.noMatch : messages.noActivity),
							),
					)

			return h.div.class('flex flex-col gap-4').children(
				h.h2.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.title)),
				h.div.class('@container flex flex-col gap-4').children(
					h.div
						.class(
							'flex min-w-0 flex-col items-start gap-3 @[640px]:flex-row @[640px]:items-center',
						)
						.children(
							TimeFramePicker(h, {
								key: 'timeframe',
								props: { value: model.timeFrame, class: 'w-full @[640px]:w-[225px]' },
								onEmit: { Changed: ({ value }) => Message.PickedTimeFrame({ value }) },
							}),
							h.div.class('hidden h-8 w-px shrink-0 bg-surface-4 @[640px]:ml-1 @[640px]:block'),
							DropdownFilterBar(h, {
								key: 'filters',
								props: {
									label: t(messages.addFilter),
									categories,
									value: { users: model.users, actions: model.actions },
									addLabel: t(messages.addFilter),
									clearLabel: t(messages.clearFilters),
									emptyOptionsLabel: t(messages.emptyFilterOptions),
									emptySearchLabel: t(messages.emptyFilterSearch),
								},
								onEmit: {
									Changed: ({ key, values }) => Message.Filtered({ key, values }),
									ClearedAll: () => Message.ClearedFilters(),
									Toggled: () => undefined,
									Hovered: () => undefined,
								},
							}),
						),
					h.div
						.class('relative')
						.attr('aria-busy', loadingFilter ? 'true' : 'false')
						.children(
							entries.length === 0 ? empty() : [table(), !alwaysTable && cards()],
							h.div
								.key('loading')
								.attr('aria-hidden', 'true')
								.class(
									'pointer-events-none absolute inset-px z-20 rounded-[calc(var(--radius-panel)-1px)] bg-surface-3 transition-opacity duration-[250ms] ease-in-out @[800px]:top-[57px] @[800px]:rounded-t-none',
									loadingFilter ? 'opacity-100' : 'opacity-0',
								),
						),
					more === 'Loading' &&
						h.div
							.key('loading-more')
							.class('h-8 rounded-xl bg-surface-3')
							.attr('aria-hidden', 'true'),
					more === 'Failed' &&
						h.div
							.key('more-failed')
							.class('flex flex-col items-center gap-2')
							.children(
								h.p
									.class('m-0 text-sm text-red')
									.attr('role', 'alert')
									.children(t(messages.moreFailed)),
								Button(h).on('click', Message.NearedEnd()).children(t(messages.loadMore)),
							),
					// Drawn anew after each page, so it asks again while the end is still in view.
					more === 'Available' &&
						!loadingFilter &&
						h.div
							.key(`end-${entries.length}`)
							.class('h-px')
							.onMount(NearEnd({}).pipe(Mount.map(() => Message.NearedEnd()))),
				),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerActivity.layer, ServerBackups.layer)))
