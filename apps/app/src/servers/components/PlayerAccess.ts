import { Cores } from '@amberite/client-runtime/core'
import { WatchAccount } from '@amberite/client-runtime/queries/desktop'
import { ServerActivity, ServerPlayerLists } from '@amberite/client-runtime/servers'
import type { LinkedMinecraftAccount } from '@amberite/contracts/backend'
import type { PlayerLists } from '@amberite/contracts/core'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import {
	type AccessMember,
	accessRoleClasses,
	accessRoleDescriptions,
	accessRoleMessages,
	AccessTable,
	assignableAccessRoles,
	shownAccessMembers,
} from '@amberite/ui/components/servers/access/AccessTable'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import {
	NotificationChange,
	Notifications,
	type NotificationType,
} from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import UserXIcon from '@modrinth/assets/icons/user-x.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftHead } from '../../account/components/MinecraftHead.ts'
import { answer } from '../servers.ts'

const messages = defineMessages({
	searchUsers: {
		id: 'servers.access-page.search-users-placeholder',
		defaultMessage: 'Search {count} {count, plural, one {user} other {users}}...',
	},
	addUser: { id: 'servers.access-page.invite-friends', defaultMessage: 'Add user' },
	username: {
		id: 'servers.grant-access-modal.minecraft-username',
		defaultMessage: 'Minecraft username',
	},
	usernamePlaceholder: {
		id: 'servers.grant-access-modal.minecraft-username.placeholder',
		defaultMessage: 'Enter Minecraft username',
	},
	usernameHelp: {
		id: 'servers.grant-access-modal.minecraft-username.help',
		defaultMessage: 'Do not use their Amberite username.',
	},
	selectRole: { id: 'servers.grant-access-modal.role.label', defaultMessage: 'Select role' },
	alreadyAdded: {
		id: 'servers.grant-access-modal.already-added-tooltip',
		defaultMessage: 'This user has already been added',
	},
	revokeAccess: { id: 'servers.remove-access-modal.header', defaultMessage: 'Revoke access' },
	revokeWarning: {
		id: 'servers.remove-access-modal.warning-body-whitelist',
		defaultMessage:
			"If you revoke a user's access to your server, you'll need to add them again to restore access.",
	},
	avatarAlt: {
		id: 'servers.remove-access-modal.user-avatar-alt',
		defaultMessage: "{username}'s avatar",
	},
	whatHappens: {
		id: 'servers.remove-access-modal.what-happens-label',
		defaultMessage: 'What happens?',
	},
	effectKicked: {
		id: 'servers.remove-access-modal.remove-effect-kicked',
		defaultMessage: 'They will immediately leave the server and will no longer be able to join',
	},
	effectStillJoins: {
		id: 'servers.remove-access-modal.remove-effect-whitelist-off',
		defaultMessage: 'They will still be able to join and play while the whitelist is off',
	},
	effectOperator: {
		id: 'servers.remove-access-modal.remove-effect-operator',
		defaultMessage: 'They will no longer be an operator, if they are one',
	},
	effectShared: {
		id: 'servers.remove-access-modal.remove-effect-shared',
		defaultMessage:
			"They will still get the server's content updates unless you remove them on the Play page",
	},
	addedTitle: {
		id: 'servers.access-page.notification.user-added.title',
		defaultMessage: 'User added',
	},
	addedText: {
		id: 'servers.access-page.notification.user-added.text',
		defaultMessage: 'Added {target} as {role}.',
	},
	addFailed: {
		id: 'servers.access-page.notification.user-add-failed.title',
		defaultMessage: 'User could not be added',
	},
	revokedTitle: {
		id: 'servers.access-page.notification.member-removed.title',
		defaultMessage: 'Access revoked',
	},
	revokedText: {
		id: 'servers.access-page.notification.member-removed.text',
		defaultMessage: 'Revoked access for {target}.',
	},
	revokeFailed: {
		id: 'servers.access-page.notification.remove-failed.title',
		defaultMessage: 'Access could not be removed',
	},
	roleFailed: {
		id: 'servers.access-page.notification.role-update-failed.title',
		defaultMessage: 'Role could not be updated',
	},
	loadFailed: {
		id: 'servers.access-page.notification.load-failed.title',
		defaultMessage: 'Access could not be loaded',
	},
	loadFailedText: {
		id: 'servers.access-page.notification.load-failed.text',
		defaultMessage: 'Refresh the page to try again.',
	},
})

const ROLE_ICONS = { whitelisted: UserIcon, banned: BanIcon }

const Role = Schema.Literals(assignableAccessRoles)

const Change = Schema.TaggedUnion({
	Add: { name: Schema.String, role: Role },
	Revoke: { id: Schema.String, name: Schema.String },
	Ban: { name: Schema.String },
	Unban: { id: Schema.String },
	/** Puts someone banned on the whitelist, which they are not on. */
	Admit: { id: Schema.String, name: Schema.String },
})
type Change = typeof Change.Type

const Revoking = Schema.Struct({ id: Schema.String, name: Schema.String, shared: Schema.Boolean })

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Sorted: {
		column: Schema.Literals(['user', 'role']),
		direction: Schema.Literals(['asc', 'desc']),
	},
	ToggledMenu: { id: Schema.NullOr(Schema.String) },
	Asked: { change: Change },
	ClickedRevoke: { user: Revoking },
	ClosedRevoke: {},
	ClickedAdd: {},
	ClosedAdd: {},
	TypedName: { name: Schema.String },
	PickedRole: { role: Role },
	Loaded: {},
	FailedLoad: { reason: Schema.NullOr(Schema.String) },
	Changed: { change: Change },
	Failed: { change: Change, reason: Schema.String },
})
type Message = typeof Message.Type

export class ChangePlayerAccess extends Command.Service<ChangePlayerAccess>()(
	'servers/ChangePlayerAccess',
	{
		args: { coreId: Schema.String, serverId: Schema.String, change: Change },
		success: Message,
		invalidates: () => [ServerActivity],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, change }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => {
							const ban = (name: string) => core.BanPlayer({ serverId, name, reason: null })
							return Change.match(change, {
								Add: ({ name, role }) =>
									role === 'banned' ? ban(name) : core.AllowPlayer({ serverId, name }),
								Revoke: ({ id }) => core.DisallowPlayer({ serverId, id }),
								Ban: ({ name }) => ban(name),
								Unban: ({ id }) => core.UnbanPlayer({ serverId, id }),
								// The ban goes last, so that nothing changed when nobody has the name any more.
								Admit: ({ id, name }) =>
									Effect.andThen(
										core.AllowPlayer({ serverId, name }),
										core.UnbanPlayer({ serverId, id }),
									),
							})
						}),
					).pipe(
						answer(
							() => Message.Changed({ change }),
							(reason) => Message.Failed({ change, reason }),
						),
					),
		),
	)
}

/** Everyone a server's lists name, once: a ban says more than being on the whitelist too. */
export const membersOf = (
	{ allowed, banned }: PlayerLists,
	owner: ReadonlyArray<LinkedMinecraftAccount>,
): ReadonlyArray<AccessMember> => {
	const plain = (id: string) => id.replaceAll('-', '').toLowerCase()
	const member = (
		{ id, name }: { readonly id: string; readonly name: string },
		role: AccessMember['role'],
	) => ({ id, username: name, avatarUrl: minecraftHead(id), role })
	return [
		...allowed
			.filter(({ id }) => !banned.some((each) => each.id === id))
			.map((player) =>
				member(
					player,
					// A server that does not check accounts has ids of its own for the same names.
					owner.some(({ id, name }) => plain(id) === plain(player.id) || name === player.name)
						? 'owner'
						: 'whitelisted',
				),
			),
		...banned.map((player) => member(player, 'banned')),
	]
}

const toast = (type: NotificationType, title: string, text: string) =>
	NotificationChange.Added({ notification: { type, title, text } })

/**
 * Who may join a server, as Modrinth's Access page lists who may manage one: its whitelist, which
 * sharing the server fills in, and its bans.
 */
export const PlayerAccess = Html.component({
	name: 'PlayerAccess',
	props: Schema.Struct({ coreId: Schema.String, serverId: Schema.String }),
	model: Schema.Struct({
		search: Schema.String,
		sort: Schema.Struct({
			column: Schema.Literals(['user', 'role']),
			direction: Schema.Literals(['asc', 'desc']),
		}),
		menu: Schema.NullOr(Schema.String),
		adding: Schema.Struct({ open: Schema.Boolean, name: Schema.String, role: Role }),
		/** Whose access the popup is about. They stay while it closes. */
		revoking: Schema.Struct({ open: Schema.Boolean, user: Schema.NullOr(Revoking) }),
		/** The load failure was told once. */
		warned: Schema.Boolean,
	}),
	restore: (model) => ({
		...model,
		menu: null,
		adding: { ...model.adding, open: false },
		revoking: { ...model.revoking, open: false },
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		lists: {
			query: ServerPlayerLists,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
			onChange: (result) =>
				AsyncResult.isFailure(result)
					? Message.FailedLoad({
							reason: Option.match(AsyncResult.error(result), {
								onNone: () => null,
								onSome: (error) => error.message,
							}),
						})
					: AsyncResult.isSuccess(result)
						? Message.Loaded()
						: undefined,
		},
		account: { query: WatchAccount, args: () => ({}) },
	},
})
	.make({
		init: () => ({
			search: '',
			sort: { column: 'role' as const, direction: 'asc' as const },
			menu: null,
			adding: { open: false, name: '', role: 'whitelisted' as const },
			revoking: { open: false, user: null },
			warned: false,
		}),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Sorted: ($, sort) => $.evolve({ sort: { column: sort.column, direction: sort.direction } }),
			ToggledMenu: ($, { id }) => $.evolve({ menu: id }),
			Asked: ($, { change }) =>
				$.evolve({ menu: null, revoking: { ...$.model.revoking, open: false } }).run(
					ChangePlayerAccess.make({ ...$.props, change }),
				),
			ClickedRevoke: ($, { user }) => $.evolve({ menu: null, revoking: { open: true, user } }),
			ClosedRevoke: ($) => $.evolve({ revoking: { ...$.model.revoking, open: false } }),
			ClickedAdd: ($) => $.evolve({ adding: { open: true, name: '', role: 'whitelisted' } }),
			ClosedAdd: ($) => $.evolve({ adding: { ...$.model.adding, open: false } }),
			TypedName: ($, { name }) => $.evolve({ adding: { ...$.model.adding, name } }),
			PickedRole: ($, { role }) => $.evolve({ adding: { ...$.model.adding, role } }),
			Loaded: ($) => ($.model.warned ? $.evolve({ warned: false }) : $.model),
			FailedLoad: ($, { reason }) =>
				$.model.warned
					? $.model
					: $.evolve({ warned: true }).send(
							Notifications,
							toast(
								'error',
								$.reads.intl.formatMessage(messages.loadFailed),
								reason ?? $.reads.intl.formatMessage(messages.loadFailedText),
							),
						),
			Changed: ($, { change }) => {
				const t = $.reads.intl.formatMessage
				if (change._tag === 'Add')
					return $.evolve({ adding: { ...$.model.adding, open: false } }).send(
						Notifications,
						toast(
							'success',
							t(messages.addedTitle),
							t(messages.addedText, {
								target: change.name,
								role: t(accessRoleMessages[change.role]),
							}),
						),
					)
				return change._tag === 'Revoke'
					? $.send(
							Notifications,
							toast(
								'success',
								t(messages.revokedTitle),
								t(messages.revokedText, { target: change.name }),
							),
						)
					: $.model
			},
			Failed: ($, { change, reason }) =>
				$.send(
					Notifications,
					toast(
						'error',
						$.reads.intl.formatMessage(
							change._tag === 'Add'
								? messages.addFailed
								: change._tag === 'Revoke'
									? messages.revokeFailed
									: messages.roleFailed,
						),
						reason,
					),
				),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const result = h.queries.lists
			const lists: PlayerLists | undefined = AsyncResult.isSuccess(result)
				? result.value
				: AsyncResult.isFailure(result)
					? Option.getOrUndefined(result.previousSuccess)?.value
					: undefined
			const account = AsyncResult.getOrElse(h.queries.account, () => null)
			const members =
				lists === undefined
					? []
					: membersOf(lists, account?._tag === 'Known' ? account.minecraftAccounts : [])
			const busy = h.isRunning(ChangePlayerAccess)
			const whitelisted = ({ id }: AccessMember) => lists?.allowed.find((each) => each.id === id)

			return h.div.class('flex flex-col gap-4').children(
				h.div.class('flex flex-col gap-2 md:flex-row').children(
					Input(h, {
						key: 'search',
						value: model.search,
						icon: SearchIcon,
						clearable: true,
						size: 'medium',
						wrapperClass: 'w-full min-w-0 md:flex-1',
						placeholder: t(messages.searchUsers, { count: members.length }),
						onInput: (search) => Message.Searched({ search: String(search ?? '') }),
						onClear: Message.Searched({ search: '' }),
					}),
					Button(h, { type: 'colored', color: 'brand', size: 'lg' })
						.class('w-full shrink-0 md:w-fit')
						.on('click', Message.ClickedAdd())
						.children(UserPlusIcon(h).attr('aria-hidden', 'true'), t(messages.addUser)),
				),
				AccessTable(h, {
					intl,
					members: shownAccessMembers(members, model.search, model.sort, (role) =>
						t(accessRoleMessages[role]),
					),
					sort: model.sort,
					menu: model.menu,
					loading: AsyncResult.isInitial(result),
					disabled: busy,
					onSort: ({ column, direction }) => Message.Sorted({ column, direction }),
					onRole: (member, role) =>
						Message.Asked({
							change:
								role === 'banned'
									? { _tag: 'Ban', name: member.username }
									: whitelisted(member) === undefined
										? { _tag: 'Admit', id: member.id, name: member.username }
										: { _tag: 'Unban', id: member.id },
						}),
					onRemove: (member) =>
						member.role === 'banned'
							? Message.Asked({ change: { _tag: 'Unban', id: member.id } })
							: Message.ClickedRevoke({
									user: {
										id: member.id,
										name: member.username,
										shared: whitelisted(member)?.shared === true,
									},
								}),
					onMenu: (id) => Message.ToggledMenu({ id }),
				}),
				AddDialog(h, {
					intl,
					...model.adding,
					taken: members.some(({ username }) => username === model.adding.name.trim()),
					busy,
				}),
				RevokeDialog(h, {
					intl,
					...model.revoking,
					whitelistOn: lists?.whitelistOn === true,
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(ServerPlayerLists.layer, WatchAccount.layer, ChangePlayerAccess.layer),
		),
	)

const cancel = (h: Html.H<Message>, intl: VIntl, message: Message) =>
	Button(h, { type: 'outlined' })
		.on('click', message)
		.children(XIcon(h).attr('aria-hidden', 'true'), intl.formatMessage(commonMessages.cancelButton))

/** Asks for a Minecraft name and what its player becomes. */
const AddDialog = (
	h: Html.H<Message>,
	{
		intl,
		open,
		name,
		role,
		taken,
		busy,
	}: {
		readonly intl: VIntl
		readonly open: boolean
		readonly name: string
		readonly role: typeof Role.Type
		/** Someone in the table has this name. */
		readonly taken: boolean
		readonly busy: boolean
	},
) => {
	const t = intl.formatMessage
	const typed = name.trim()
	const disabled = typed === '' || taken || busy
	const submit = Message.Asked({ change: { _tag: 'Add', name: typed, role } })
	return NewModal(h, {
		key: 'add-user',
		props: {
			open,
			header: t(messages.addUser),
			width: '34rem',
			maxWidth: '34rem',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedAdd(), AfterHide: () => undefined },
		slots: {
			body: h.form
				.class('flex flex-col gap-6')
				.on('submit', disabled ? Message.TypedName({ name }) : submit)
				.children(
					h.div.class('flex flex-col gap-2').children(
						h.label
							.attr('for', 'grant-access-target')
							.class('font-semibold text-contrast')
							.children(t(messages.username)),
						Input(h, {
							key: 'name',
							id: 'grant-access-target',
							icon: SearchIcon,
							value: name,
							placeholder: t(messages.usernamePlaceholder),
							autocomplete: 'off',
							spellcheck: false,
							wrapperClass: 'w-full',
							inputAttrs: { autofocus: '' },
							onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
						}),
						h.span.class('m-0 text-base text-primary').children(t(messages.usernameHelp)),
					),
					h.div.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(t(messages.selectRole)),
						h.div.class('flex flex-col gap-3').children(
							assignableAccessRoles.map((each) => {
								const selected = each === role
								return h.button
									.key(each)
									.attrs({ type: 'button', 'aria-pressed': selected ? 'true' : 'false' })
									.class(
										'flex w-full cursor-pointer items-center gap-3 rounded-[20px] border border-solid p-3 text-left transition-all hover:brightness-110 active:scale-[0.98]',
										selected
											? 'border-brand bg-brand-highlight'
											: 'border-transparent bg-surface-4',
									)
									.on('click', Message.PickedRole({ role: each }))
									.children(
										h.span
											.class(
												'flex size-12 shrink-0 items-center justify-center rounded-2xl border border-solid',
												selected
													? 'border-brand bg-brand-highlight text-brand'
													: 'border-surface-5 text-secondary',
											)
											.children(
												ROLE_ICONS[each](h)
													.class('size-8')
													.attrs({ 'stroke-width': '1.5', 'aria-hidden': 'true' }),
											),
										h.span
											.class('flex min-w-0 flex-1 flex-col gap-1')
											.children(
												h.span
													.class('text-base font-semibold text-contrast')
													.children(t(accessRoleMessages[each])),
												h.span
													.class('text-sm font-medium text-primary')
													.children(t(accessRoleDescriptions[each])),
											),
									)
							}),
						),
					),
				),
			actions: h.div.class('flex justify-end gap-2').children(
				cancel(h, intl, Message.ClosedAdd()),
				Tooltip(h, {
					key: 'taken',
					text: taken ? t(messages.alreadyAdded) : undefined,
					trigger: Button(h, { type: 'colored', color: 'brand', disabled, loading: busy })
						.on('click', submit)
						.children(UserPlusIcon(h).attr('aria-hidden', 'true'), t(messages.addUser)),
				}),
			),
		},
	})
}

/** Asks before someone comes off the whitelist, and says what that does. */
const RevokeDialog = (
	h: Html.H<Message>,
	{
		intl,
		open,
		user,
		whitelistOn,
	}: {
		readonly intl: VIntl
		readonly open: boolean
		readonly user: typeof Revoking.Type | null
		readonly whitelistOn: boolean
	},
) => {
	const t = intl.formatMessage
	const effects = [
		whitelistOn ? messages.effectKicked : messages.effectStillJoins,
		messages.effectOperator,
		...(user?.shared === true ? [messages.effectShared] : []),
	]
	return NewModal(h, {
		key: 'revoke-access',
		props: { open, header: t(messages.revokeAccess), maxWidth: '470px' },
		onEmit: { Hide: () => Message.ClosedRevoke(), AfterHide: () => undefined },
		slots: {
			body:
				user !== null &&
				h.div.class('flex flex-col gap-4').children(
					Admonition(h, { type: 'warning', body: t(messages.revokeWarning) }).class('shadow-none'),
					h.div.class('flex min-w-0 items-center gap-2 rounded-[20px] bg-surface-2 p-3').children(
						Avatar(h, {
							key: 'avatar',
							props: {
								src: minecraftHead(user.id),
								alt: t(messages.avatarAlt, { username: user.name }),
								tintBy: user.name,
								size: '40px',
								circle: true,
								noShadow: true,
							},
						}),
						h.span.class('min-w-0 truncate font-medium text-contrast').children(user.name),
						h.span
							.class(
								'inline-flex h-6 shrink-0 items-center rounded-full border border-solid px-2 py-1 text-sm font-medium leading-none',
								accessRoleClasses.whitelisted,
							)
							.children(t(accessRoleMessages.whitelisted)),
					),
					h.div
						.class('flex flex-col gap-2')
						.children(
							h.span.class('font-semibold text-contrast').children(t(messages.whatHappens)),
							h.ul
								.class('m-0 list-disc pl-6 text-primary')
								.children(
									effects.map((effect) =>
										h.li
											.key(effect.id)
											.class('leading-6 marker:text-secondary')
											.children(t(effect)),
									),
								),
						),
					h.div.class('flex justify-end gap-2 pt-1').children(
						cancel(h, intl, Message.ClosedRevoke()),
						Button(h, { type: 'colored', color: 'orange' })
							.on(
								'click',
								Message.Asked({ change: { _tag: 'Revoke', id: user.id, name: user.name } }),
							)
							.children(UserXIcon(h).attr('aria-hidden', 'true'), t(messages.revokeAccess)),
					),
				),
		},
	})
}
