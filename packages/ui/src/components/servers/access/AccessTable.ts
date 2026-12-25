import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import UserXIcon from '@modrinth/assets/icons/user-x.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../../composables/i18n.ts'
import { ActionMenu } from '../../floating/ActionMenu.ts'
import { Tooltip } from '../../floating/Tooltip.ts'
import { Avatar } from '../../base/Avatar.ts'
import { IconButton } from '../../base/buttons/IconButton.ts'
import { Combobox } from '../../base/Combobox.ts'
import { type SortDirection, Table } from '../../base/Table.ts'

/** What a user of the table may be made; its owner stays the owner. */
export type AssignableAccessRole = 'whitelisted' | 'banned'
export type AccessRole = 'owner' | AssignableAccessRole

export type AccessMember = {
	readonly id: string
	readonly username: string
	readonly avatarUrl: string | null
	readonly role: AccessRole
}

export type AccessSort = {
	readonly column: 'user' | 'role'
	readonly direction: SortDirection
}

const messages = defineMessages({
	userColumn: { id: 'servers.access-table.column.user', defaultMessage: 'User' },
	roleColumn: { id: 'servers.access-table.column.role', defaultMessage: 'Role' },
	actionsColumn: { id: 'servers.access-table.column.actions', defaultMessage: 'Actions' },
	memberActionsLabel: {
		id: 'servers.access-table.member-actions-label',
		defaultMessage: 'Actions for {username}',
	},
	roleLabel: { id: 'servers.access-table.role-label', defaultMessage: 'Role of {username}' },
	removeUser: { id: 'servers.access-table.action.remove-user', defaultMessage: 'Revoke access' },
	unban: { id: 'servers.access-table.action.unban', defaultMessage: 'Unban' },
	emptyState: {
		id: 'servers.access-table.empty',
		defaultMessage: 'No users match your filters.',
	},
	userAvatarAlt: {
		id: 'servers.access-table.user-avatar-alt',
		defaultMessage: "{username}'s avatar",
	},
})

export const accessRoleMessages = defineMessages({
	owner: { id: 'servers.access-role.owner', defaultMessage: 'Owner' },
	whitelisted: { id: 'servers.access-role.whitelisted', defaultMessage: 'Whitelisted' },
	banned: { id: 'servers.access-role.banned', defaultMessage: 'Banned' },
})

export const accessRoleDescriptions = defineMessages({
	whitelisted: {
		id: 'servers.access-role.whitelisted-description',
		defaultMessage: 'Join the server while its whitelist is on.',
	},
	banned: {
		id: 'servers.access-role.banned-description',
		defaultMessage: 'Kept off the server, even while its whitelist is off.',
	},
})

export const assignableAccessRoles = ['whitelisted', 'banned'] as const

const ROLE_ORDER: Record<AccessRole, number> = { owner: 0, whitelisted: 1, banned: 2 }

export const accessRoleClasses: Record<AccessRole, string> = {
	owner: 'border-orange !bg-highlight-orange !text-orange',
	whitelisted: 'border-green !bg-highlight-green !text-green',
	banned: 'border-red !bg-highlight-red !text-red',
}

/** The members `search` finds, by name or role, in the order `sort` asks for. */
export const shownAccessMembers = (
	members: ReadonlyArray<AccessMember>,
	search: string,
	{ column, direction }: AccessSort,
	roleName: (role: AccessRole) => string,
): ReadonlyArray<AccessMember> => {
	const query = search.trim().toLowerCase()
	const sign = direction === 'asc' ? 1 : -1
	return members
		.filter(({ username, role }) =>
			[username, roleName(role)].some((value) => value.toLowerCase().includes(query)),
		)
		.toSorted(
			(a, b) =>
				(column === 'role' ? sign * (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) : 0) ||
				(column === 'user' ? sign : 1) * a.username.localeCompare(b.username),
		)
}

const actionClass =
	'text-secondary hover:!filter-none focus-visible:!filter-none active:!scale-100 active:!filter-none'

/** Who may join a server: a table, or cards on a small screen. */
export const AccessTable = <M>(
	h: Html.H<M>,
	{
		intl,
		members,
		sort,
		menu,
		loading = false,
		disabled = false,
		onSort,
		onRole,
		onRemove,
		onMenu,
	}: {
		readonly intl: VIntl
		/** Those to show, in order. */
		readonly members: ReadonlyArray<AccessMember>
		readonly sort: AccessSort
		/** The member whose card has its menu open. */
		readonly menu: string | null
		readonly loading?: boolean
		readonly disabled?: boolean
		readonly onSort: (sort: AccessSort) => M
		readonly onRole: (member: AccessMember, role: AssignableAccessRole) => M
		readonly onRemove: (member: AccessMember) => M
		readonly onMenu: (id: string | null) => M
	},
) => {
	const t = intl.formatMessage
	const user = (member: AccessMember, place: 'table' | 'card') =>
		h.span.class('inline-flex max-w-full min-w-0 items-center gap-2 text-primary').children(
			Avatar(h, {
				key: `${place}-avatar-${member.id}`,
				props: {
					src: member.avatarUrl,
					alt: t(messages.userAvatarAlt, { username: member.username }),
					tintBy: member.username,
					size: place === 'table' ? '22px' : '24px',
					circle: true,
					noShadow: true,
				},
			}),
			Tooltip(h, {
				key: `${place}-name-${member.id}`,
				text: member.username,
				truncated: true,
				trigger: h.a
					.class('min-w-0 cursor-default truncate font-medium text-inherit')
					.children(member.username),
			}),
		)
	const role = (member: AccessMember, place: 'table' | 'card') =>
		member.role === 'owner'
			? h.span
					.class(
						'inline-flex h-7 w-fit max-w-full items-center truncate rounded-full border border-solid px-2.5 py-1 text-sm font-semibold leading-none',
						accessRoleClasses.owner,
					)
					.children(t(accessRoleMessages.owner))
			: Combobox(h, {
					key: `${place}-role-${member.id}`,
					label: t(messages.roleLabel, { username: member.username }),
					options: assignableAccessRoles.map((value) => ({
						value,
						label: t(accessRoleMessages[value]),
						subLabel: t(accessRoleDescriptions[value]),
					})),
					value: member.role,
					disabled,
					class: 'w-fit max-w-full',
					triggerClass: `${accessRoleClasses[member.role]} !inline-flex !w-auto !min-w-0 !h-7 !rounded-full !border !border-solid !px-2.5 !py-1 !gap-1 !text-sm !font-semibold !leading-5 !shadow-none`,
					menuClass: 'min-w-72 !rounded-[24px] !bg-surface-3',
					onSelect: (role) => onRole(member, role),
				})
	const removal = (member: AccessMember) =>
		member.role === 'banned'
			? { label: t(messages.unban), icon: XIcon }
			: { label: t(messages.removeUser), icon: UserXIcon }
	const card = (member: AccessMember) =>
		h.div
			.key(member.id)
			.class('card-surface flex min-w-0 flex-col gap-3 bg-surface-2 p-4')
			.children(
				h.div.class('flex min-w-0 items-center justify-between gap-2').children(
					user(member, 'card'),
					member.role !== 'owner' &&
						ActionMenu(h, {
							key: `menu-${member.id}`,
							label: t(messages.memberActionsLabel, { username: member.username }),
							open: menu === member.id,
							onOpenChange: (open) => onMenu(open ? member.id : null),
							options: [
								{ id: 'remove', ...removal(member), danger: true, onPick: onRemove(member) },
							],
							view: ({ button }) =>
								button(
									IconButton(h, {
										label: t(messages.memberActionsLabel, { username: member.username }),
										type: 'quiet',
									}),
									disabled,
								)
									.class('shrink-0', actionClass)
									.children(MoreVerticalIcon(h).class('size-5').attr('aria-hidden', 'true')),
						}),
				),
				h.div
					.class('flex min-w-0 flex-col gap-1')
					.children(
						h.span.class('text-sm font-semibold text-secondary').children(t(messages.roleColumn)),
						role(member, 'card'),
					),
			)
	if (members.length === 0)
		return h.div
			.class('card-surface overflow-hidden bg-transparent')
			.children(
				h.div
					.class('grid h-14 grid-cols-[60%_28%_12%] items-center bg-surface-3 font-semibold')
					.children(
						h.div.class('pl-4 text-secondary').children(t(messages.userColumn)),
						h.div.class('text-secondary').children(t(messages.roleColumn)),
						h.div.class('pr-4 text-right text-secondary').children(t(messages.actionsColumn)),
					),
				h.div
					.class(
						'min-h-[88px] border-0 border-t border-solid border-surface-4 bg-surface-2 px-4 py-8 text-center text-secondary',
					)
					.children(loading ? null : t(messages.emptyState)),
			)
	const cells = {
		user: ({ row }: { readonly row: AccessMember }) =>
			[user(row, 'table')] satisfies View.Children<M>,
		role: ({ row }: { readonly row: AccessMember }) => [role(row, 'table')],
		actions: ({ row }: { readonly row: AccessMember }) => {
			if (row.role === 'owner') return []
			const { label, icon } = removal(row)
			return [
				h.div.class('flex items-center justify-end gap-1').children(
					Tooltip(h, {
						key: `remove-${row.id}`,
						text: label,
						trigger: IconButton(h, { label, type: 'quiet', disabled })
							.class(actionClass, 'hover:text-red')
							.on('click', onRemove(row))
							.children(icon(h).attr('aria-hidden', 'true')),
					}),
				),
			]
		},
	}
	return h.div.children(
		h.div.class('hidden sm:block').children(
			Table<M, 'user' | 'role' | 'actions', AccessMember>(h, {
				columns: [
					{ key: 'user', label: t(messages.userColumn), enableSorting: true },
					{ key: 'role', label: t(messages.roleColumn), width: '28%', enableSorting: true },
					{ key: 'actions', label: t(messages.actionsColumn), align: 'right', width: '7rem' },
				],
				data: members,
				tableMinWidth: '42rem',
				sortColumn: sort.column,
				sortDirection: sort.direction,
				onSort: (column, direction) =>
					onSort({ column: column === 'role' ? 'role' : 'user', direction }),
				cells,
			}),
		),
		h.div.class('flex flex-col gap-3 sm:hidden').children(members.map(card)),
	)
}
