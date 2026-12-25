import FilterIcon from '@modrinth/assets/icons/filter.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Avatar } from '../base/Avatar.ts'
import { Button } from '../base/buttons/Button.ts'
import { IconButton } from '../base/buttons/IconButton.ts'
import { Input } from '../base/inputs/Input.ts'
import { type SortDirection, Table, type TableColumn } from '../base/Table.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { useRelativeTime } from '../../composables/how-ago.ts'
import { defineMessages, type VIntl } from '../../composables/i18n.ts'

export type InvitedPlayerMethod = 'direct' | 'link'

export type InvitedPlayerRow = {
	readonly id: string
	readonly username: string
	readonly avatarUrl: string | null
	/** Epoch milliseconds; null while the invite is pending. */
	readonly joinedAt: number | null
	readonly lastPlayedAt: number | null
	readonly method: InvitedPlayerMethod
}

export type InvitedPlayerColumn = 'username' | 'joined' | 'lastPlayed' | 'actions'

/** What the table shows of its rows, which its owner keeps. */
export type InvitedPlayersView = {
	readonly search: string
	readonly sortColumn: InvitedPlayerColumn
	readonly sortDirection: SortDirection
	readonly methodFilter: InvitedPlayerMethod | 'all'
}

export const initialInvitedPlayersView: InvitedPlayersView = {
	search: '',
	sortColumn: 'joined',
	sortDirection: 'desc',
	methodFilter: 'all',
}

const messages = defineMessages({
	searchUsers: {
		id: 'servers.play.players.search-users',
		defaultMessage: 'Search {count} users...',
	},
	invitePlayers: { id: 'servers.play.card.app.invite-button', defaultMessage: 'Invite players' },
	all: { id: 'servers.play.players.all', defaultMessage: 'All' },
	username: { id: 'servers.play.players.username', defaultMessage: 'Username' },
	joined: { id: 'servers.play.players.joined', defaultMessage: 'Joined' },
	lastPlayed: { id: 'servers.play.players.last-played', defaultMessage: 'Last played' },
	actions: { id: 'servers.play.players.actions', defaultMessage: 'Actions' },
	pending: { id: 'servers.play.players.pending', defaultMessage: 'Pending' },
	never: { id: 'servers.play.players.never', defaultMessage: 'Never' },
	avatarAlt: { id: 'servers.play.players.avatar-alt', defaultMessage: "{username}'s avatar" },
	revokeAccess: { id: 'servers.play.players.revoke-access', defaultMessage: 'Revoke access' },
	revokeAccessFor: {
		id: 'servers.play.players.revoke-access-for',
		defaultMessage: 'Revoke access for {username}',
	},
	loadingUsers: { id: 'servers.play.players.loading', defaultMessage: 'Loading users...' },
	noUsersJoined: {
		id: 'app.instance.share.members.empty',
		defaultMessage: 'No users have joined yet',
	},
	noUsersMatchFilters: {
		id: 'app.instance.share.members.no-filter-results',
		defaultMessage: 'No users match your filters.',
	},
	direct: { id: 'servers.play.players.method.direct', defaultMessage: 'Direct invite' },
	link: { id: 'servers.play.players.method.link', defaultMessage: 'Share link' },
})

/** The rows `view` shows, in its order. */
export function shownInvitedPlayers(
	rows: ReadonlyArray<InvitedPlayerRow>,
	view: InvitedPlayersView,
	labels: {
		readonly relative: (date: number) => string
		readonly never: string
		readonly pending: string
	},
): ReadonlyArray<InvitedPlayerRow> {
	const query = view.search.trim().toLowerCase()
	const time = (date: number | null) => date ?? Number.NEGATIVE_INFINITY
	const compare = (a: InvitedPlayerRow, b: InvitedPlayerRow) =>
		view.sortColumn === 'username'
			? a.username.localeCompare(b.username)
			: view.sortColumn === 'lastPlayed'
				? time(a.lastPlayedAt) - time(b.lastPlayedAt)
				: // A pending invite is newer than anyone who joined.
					(a.joinedAt === null ? Number.MAX_SAFE_INTEGER : time(a.joinedAt)) -
						(b.joinedAt === null ? Number.MAX_SAFE_INTEGER : time(b.joinedAt)) ||
					a.username.localeCompare(b.username)
	return rows
		.filter((row) => view.methodFilter === 'all' || row.method === view.methodFilter)
		.filter(
			(row) =>
				query === '' ||
				[
					row.username,
					row.lastPlayedAt === null ? labels.never : labels.relative(row.lastPlayedAt),
					row.joinedAt === null ? labels.pending : labels.relative(row.joinedAt),
				].some((value) => value.toLowerCase().includes(query)),
		)
		.toSorted((a, b) => (view.sortDirection === 'asc' ? compare(a, b) : -compare(a, b)))
}

const filterClass = (active: boolean) => [
	'cursor-pointer rounded-full border border-solid px-3 py-1.5 text-base font-semibold leading-5 transition-all duration-100 active:scale-[0.97]',
	active
		? 'border-brand bg-brand-highlight text-brand'
		: 'border-surface-5 bg-surface-4 text-primary hover:bg-surface-5',
]

const columnClass = 'whitespace-nowrap !px-4'

const pill =
	'inline-flex h-7 items-center rounded-full border border-solid border-surface-5 bg-surface-4 px-2.5 py-1 text-sm font-semibold text-secondary'

/**
 * The people a share or a server reaches: a search, the owner's push and invite buttons, and who
 * joined and when they last played, with revoking for its owner. A table, or cards on a small screen.
 */
export const InvitedPlayersTable = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		rows,
		loading = false,
		view,
		canManage,
		disabled = false,
		inviteLabel,
		inviteDisabled = false,
		invitePending = false,
		pushUpdate,
		userHref,
		onView,
		onInvite,
		onRemove,
	}: {
		readonly intl: VIntl
		readonly rows: ReadonlyArray<InvitedPlayerRow>
		readonly loading?: boolean
		readonly view: InvitedPlayersView
		readonly canManage: boolean
		readonly disabled?: boolean
		readonly inviteLabel?: string
		readonly inviteDisabled?: boolean
		readonly invitePending?: boolean
		/** Stands before the invite button. */
		readonly pushUpdate?: View.Content<M, R>
		readonly userHref: (row: InvitedPlayerRow) => string | undefined
		readonly onView: (view: InvitedPlayersView) => M
		readonly onInvite: M
		readonly onRemove: (row: InvitedPlayerRow) => M
	},
) => {
	const t = intl.formatMessage
	const relative = useRelativeTime(intl, { style: 'narrow' })
	const dateTime = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
	const shown = shownInvitedPlayers(rows, view, {
		relative,
		never: t(messages.never),
		pending: t(messages.pending),
	})
	const methods = (['direct', 'link'] as const).filter((method) =>
		rows.some((row) => row.method === method),
	)
	const when = (key: string, date: number) =>
		Tooltip(h, {
			key,
			text: dateTime(date),
			// An `a` with no `href` is plain text that still carries a hover tooltip.
			trigger: h.a.class('cursor-default text-inherit').children(relative(date)),
		})
	const columns: ReadonlyArray<TableColumn<InvitedPlayerColumn>> = [
		{
			key: 'username',
			label: t(messages.username),
			width: '25%',
			enableSorting: true,
			headerClass: columnClass,
			cellClass: columnClass,
		},
		{
			key: 'joined',
			label: t(messages.joined),
			width: '25%',
			enableSorting: true,
			defaultSortDirection: 'desc',
			headerClass: columnClass,
			cellClass: columnClass,
		},
		{
			key: 'lastPlayed',
			label: t(messages.lastPlayed),
			width: '25%',
			enableSorting: true,
			headerClass: columnClass,
			cellClass: columnClass,
		},
		...(canManage
			? [
					{
						key: 'actions',
						label: t(messages.actions),
						align: 'right',
						width: '1%',
						headerClass: columnClass,
						cellClass: columnClass,
					} as const,
				]
			: []),
	]
	const empty = [
		loading && LoaderCircleIcon(h).class('size-6').attr('aria-hidden', 'true'),
		t(
			loading
				? messages.loadingUsers
				: rows.length === 0
					? messages.noUsersJoined
					: messages.noUsersMatchFilters,
		),
	]
	const person = (row: InvitedPlayerRow, place: 'table' | 'card') =>
		Tooltip(h, {
			key: `${place}-name-${row.id}`,
			text: row.username,
			truncated: true,
			trigger: h.a
				.attr('href', userHref(row))
				.class(
					'block min-w-0 max-w-full truncate font-medium text-primary',
					userHref(row) !== undefined && 'hover:underline',
				)
				.children(
					h.span.class('mr-2 inline-block align-middle').children(
						Avatar(h, {
							key: `${place}-avatar-${row.id}`,
							props: {
								src: row.avatarUrl,
								alt: t(messages.avatarAlt, { username: row.username }),
								tintBy: row.username,
								size: '24px',
								circle: true,
								noShadow: true,
							},
						}),
					),
					h.span.class('align-middle').children(row.username),
				),
		})
	const joined = (row: InvitedPlayerRow, place: 'table' | 'card') =>
		row.joinedAt === null
			? h.span.class(pill).children(t(messages.pending))
			: when(`${place}-joined-${row.id}`, row.joinedAt)
	const lastPlayed = (row: InvitedPlayerRow, place: 'table' | 'card') =>
		row.lastPlayedAt === null
			? h.span.children(t(messages.never))
			: when(`${place}-played-${row.id}`, row.lastPlayedAt)
	const revoke = (row: InvitedPlayerRow, place: 'table' | 'card') =>
		Tooltip(h, {
			key: `${place}-revoke-${row.id}`,
			text: t(messages.revokeAccess),
			trigger: IconButton(h, {
				label: t(messages.revokeAccessFor, { username: row.username }),
				type: 'quiet',
				disabled,
			})
				.class(
					'shrink-0 text-secondary hover:!filter-none hover:text-red focus-visible:!filter-none',
				)
				.on('click', onRemove(row))
				.children(XIcon(h).attr('aria-hidden', 'true')),
		})
	const card = (row: InvitedPlayerRow) =>
		h.div
			.key(row.id)
			.class('card-surface flex min-w-0 flex-col gap-3 bg-surface-2 p-4')
			.children(
				h.div
					.class('flex min-w-0 items-center justify-between gap-2')
					.children(person(row, 'card'), canManage && revoke(row, 'card')),
				h.div.class('grid grid-cols-2 gap-3').children(
					(
						[
							[messages.joined, joined(row, 'card')],
							[messages.lastPlayed, lastPlayed(row, 'card')],
						] as const
					).map(([label, value]) =>
						h.div
							.class('flex min-w-0 flex-col items-start gap-1')
							.children(
								h.span.class('text-sm font-semibold text-secondary').children(t(label)),
								value,
							),
					),
				),
			)
	return h.div.class('flex min-w-0 flex-col gap-4').children(
		h.div.class('flex flex-col gap-2').children(
			h.div.class('flex flex-col gap-2 sm:flex-row sm:items-center').children(
				Input(h, {
					key: 'search',
					value: view.search,
					icon: SearchIcon,
					clearable: true,
					size: 'medium',
					wrapperClass: 'w-full min-w-0 sm:flex-1',
					placeholder: t(messages.searchUsers, { count: rows.length }),
					onInput: (search) => onView({ ...view, search: String(search ?? '') }),
					onClear: onView({ ...view, search: '' }),
				}),
				canManage &&
					h.div.class('flex gap-2').children(
						pushUpdate,
						Button(h, {
							type: 'colored',
							color: 'brand',
							size: 'lg',
							disabled: inviteDisabled,
							loading: invitePending,
						})
							.class('min-w-0 flex-1 sm:flex-none')
							.on('click', onInvite)
							.children(
								(invitePending ? LoaderCircleIcon(h) : UserPlusIcon(h)).attr('aria-hidden', 'true'),
								inviteLabel ?? t(messages.invitePlayers),
							),
					),
			),
			methods.length > 1 &&
				h.div.class('flex flex-wrap items-center gap-1.5').children(
					FilterIcon(h).class('size-5 shrink-0 text-secondary').attr('aria-hidden', 'true'),
					h.button
						.attrs({
							type: 'button',
							'aria-pressed': view.methodFilter === 'all' ? 'true' : 'false',
						})
						.class(...filterClass(view.methodFilter === 'all'))
						.on('click', onView({ ...view, methodFilter: 'all' }))
						.children(t(messages.all)),
					methods.map((method) =>
						h.button
							.key(method)
							.attrs({
								type: 'button',
								'aria-pressed': view.methodFilter === method ? 'true' : 'false',
							})
							.class(...filterClass(view.methodFilter === method))
							.on(
								'click',
								onView({ ...view, methodFilter: view.methodFilter === method ? 'all' : method }),
							)
							.children(t(messages[method])),
					),
				),
		),
		shown.length === 0
			? h.div
					.class(
						'card-surface flex h-64 items-center justify-center gap-2 bg-surface-2 px-4 text-center text-secondary sm:hidden',
					)
					.children(empty)
			: h.div.class('flex flex-col gap-3 sm:hidden').children(shown.map(card)),
		h.div.class('hidden sm:block').children(
			Table<M, InvitedPlayerColumn, InvitedPlayerRow, R>(h, {
				columns,
				data: shown,
				tableLayout: 'auto',
				tableMinWidth: '42rem',
				sortColumn: view.sortColumn,
				sortDirection: view.sortDirection,
				onSort: (column, direction) =>
					onView({ ...view, sortColumn: column as InvitedPlayerColumn, sortDirection: direction }),
				emptyState: [
					h.div
						.class('flex h-64 items-center justify-center gap-2 px-4 text-center text-secondary')
						.children(empty),
				],
				cells: {
					username: ({ row }) => [
						h.div
							.class('flex min-w-0 max-w-full items-center gap-2')
							.children(person(row, 'table')),
					],
					joined: ({ row }) => [joined(row, 'table')],
					lastPlayed: ({ row }) => [lastPlayed(row, 'table')],
					actions: ({ row }) => [
						h.div.class('flex items-center justify-end').children(revoke(row, 'table')),
					],
				},
			}),
		),
	)
}
