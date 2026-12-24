import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { NotificationChange, Notifications } from '../../../providers/notifications.ts'
import { commonMessages } from '../../../utils/common-messages.ts'
import { minecraftNameOf, nameOf } from '../../../utils/names.ts'
import { Admonition } from '../../base/Admonition.ts'
import { Avatar } from '../../base/Avatar.ts'
import { Button } from '../../base/buttons/Button.ts'
import { Input } from '../../base/inputs/Input.ts'
import { ScrollFade } from '../../base/ScrollFade.ts'
import { HoverTip } from '../../floating/HoverTip.ts'
import { NewModal } from '../../modal/NewModal.ts'
import { InviteLinkEditor } from './InviteLinkEditor.ts'

const messages = defineMessages({
	friendsHeading: {
		id: 'sharing.invite-players-modal.friends-heading',
		defaultMessage: 'Your friends - {count}',
	},
	searchPlaceholder: {
		id: 'sharing.invite-players-modal.minecraft-search-placeholder',
		defaultMessage: 'Enter Minecraft username',
	},
	add: { id: 'sharing.invite-players-modal.add', defaultMessage: 'Add' },
	invite: { id: 'sharing.invite-players-modal.invite', defaultMessage: 'Invite' },
	added: { id: 'sharing.invite-players-modal.added', defaultMessage: 'Added' },
	noFriends: { id: 'sharing.invite-players-modal.no-friends', defaultMessage: 'No friends found.' },
	noSearchResults: {
		id: 'sharing.invite-players-modal.no-search-results',
		defaultMessage: 'No matching users found.',
	},
	searching: { id: 'sharing.invite-players-modal.searching', defaultMessage: 'Searching...' },
	inviteLinkHeading: {
		id: 'sharing.invite-players-modal.invite-link-heading',
		defaultMessage: 'Or use an invite link',
	},
	expiresInHours: {
		id: 'sharing.invite-players-modal.invite-expires-in-hours',
		defaultMessage: 'Your invite link expires in {count, plural, one {# hour} other {# hours}}.',
	},
	expiresInDays: {
		id: 'sharing.invite-players-modal.invite-expires-in-days',
		defaultMessage: 'Your invite link expires in {count, plural, one {# day} other {# days}}.',
	},
	editInviteLink: {
		id: 'sharing.invite-players-modal.edit-invite-link',
		defaultMessage: 'Edit invite link.',
	},
	linkCopiedTitle: {
		id: 'sharing.invite-players-modal.link-copied-title',
		defaultMessage: 'Link copied',
	},
	linkCopiedText: {
		id: 'sharing.invite-players-modal.link-copied-text',
		defaultMessage: 'The invite link has been copied to your clipboard.',
	},
	linkCopyFailedTitle: {
		id: 'sharing.invite-players-modal.link-copy-failed-title',
		defaultMessage: 'Failed to copy link',
	},
	avatarAlt: {
		id: 'sharing.invite-players-modal.avatar-alt',
		defaultMessage: "{username}'s avatar",
	},
})

/** The shortest name worth a search. */
const MIN_SEARCH = 2
const HOUR = 3_600_000

const Person = Schema.Struct({
	id: Schema.String,
	/** A Minecraft name of theirs. */
	username: Schema.String,
	/** The name they chose to go by, shown first. */
	displayName: Schema.NullOr(Schema.String),
	avatarUrl: Schema.NullOr(Schema.String),
})
type Person = typeof Person.Type

/** Someone in the friends list, and whether they are invited already. */
const Friend = Schema.Struct({
	...Person.fields,
	online: Schema.Boolean,
	status: Schema.Literals(['available', 'pending', 'added']),
	/** Their profile. */
	href: Schema.String,
})
export type InviteFriend = typeof Friend.Type

const Message = UiSchema.TaggedEnum({
	Typed: { query: Schema.String },
	ChangedOpen: { open: Schema.Boolean },
	Picked: { user: Person },
	ClickedAdd: { user: Person },
	ClickedInvite: { user: Person },
	ClickedCancel: { userId: Schema.String },
	ClickedCopy: { url: Schema.String },
	Copied: {},
	FailedCopy: { reason: Schema.String },
	ToggledEditor: { open: Schema.Boolean },
	SavedLink: { maxAgeSeconds: Schema.Number, maxUses: Schema.Number },
	Hid: {},
})

const InvitePlayersModalEvents = UiSchema.TaggedEnum({
	/** The name typed so far, or '' while it is too short to look up. */
	Searched: { query: Schema.String },
	/** `searched` tells someone found by name from someone in the friends list. */
	Invited: { user: Person, searched: Schema.Boolean },
	Cancelled: { userId: Schema.String },
	/** The parent answers by setting `editingLink`. */
	ToggledLinkEditor: { open: Schema.Boolean },
	/** The parent makes the new link, then sets `editingLink` false. */
	SavedLink: { maxAgeSeconds: Schema.Number, maxUses: Schema.Number },
	Hide: {},
})

const CopyLink = Command.make(
	'sharing/CopyInviteLink',
	{ args: { url: Schema.String } },
	({ url }) =>
		Effect.tryPromise({
			try: () => navigator.clipboard.writeText(url),
			catch: (error) => (error instanceof Error ? error.message : String(error)),
		}).pipe(
			Effect.match({
				onSuccess: () => Message.Copied(),
				onFailure: (reason) => Message.FailedCopy({ reason }),
			}),
		),
)

/**
 * The old `InvitePlayersModal`: invites people by name, from the friends list, or with a link. The
 * parent looks people up, invites them and makes the link, and drops this on `Hide`.
 */
export const InvitePlayersModal = Html.component({
	name: 'InvitePlayersModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		header: Schema.String,
		friends: Schema.Array(Friend),
		/** Why it isn't known who is invited, shown instead of the friends. */
		friendsError: Schema.optional(Schema.Struct({ title: Schema.String, text: Schema.String })),
		/** Whom the search found, or null while it runs. */
		found: Schema.NullOr(Schema.Array(Person)),
		canInvite: Schema.Boolean,
		/** Why no one can be invited, as the Add button's tooltip. */
		inviteDisabledMessage: Schema.optional(Schema.String),
		link: Schema.NullOr(
			Schema.Struct({ url: Schema.String, expiresAt: Schema.Number, maxUses: Schema.Number }),
		),
		/** How many more people there is room for. */
		linkMaxUsesLimit: Schema.Number,
		editingLink: Schema.Boolean,
		savingLink: Schema.Boolean,
	}),
	model: Schema.Struct({
		query: Schema.String,
		open: Schema.Boolean,
		picked: Schema.NullOr(Person),
	}),
	message: Message,
	events: InvitePlayersModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ query: '', open: false, picked: null }),
	update: {
		Typed: ($, { query }) => {
			const long = query.trim().length >= MIN_SEARCH
			return $.evolve({ query, picked: null, open: long }).emit(
				InvitePlayersModalEvents.Searched({ query: long ? query.trim() : '' }),
			)
		},
		ChangedOpen: ($, { open }) =>
			$.evolve({ open: open && $.model.query.trim().length >= MIN_SEARCH }),
		Picked: ($, { user }) => $.evolve({ query: nameOf(user), picked: user, open: false }),
		ClickedAdd: ($, { user }) =>
			$.evolve({ query: '', picked: null, open: false }).emit(
				InvitePlayersModalEvents.Invited({ user, searched: true }),
			),
		ClickedInvite: ($, { user }) =>
			$.emit(InvitePlayersModalEvents.Invited({ user, searched: false })),
		ClickedCancel: ($, { userId }) => $.emit(InvitePlayersModalEvents.Cancelled({ userId })),
		ClickedCopy: ($, { url }) => $.run(CopyLink.make({ url })),
		Copied: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.linkCopiedTitle),
						text: $.reads.intl.formatMessage(messages.linkCopiedText),
						type: 'success',
					},
				}),
			),
		FailedCopy: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.linkCopyFailedTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		ToggledEditor: ($, { open }) => $.emit(InvitePlayersModalEvents.ToggledLinkEditor({ open })),
		SavedLink: ($, settings) => $.emit(InvitePlayersModalEvents.SavedLink(settings)),
		Hid: ($) => $.emit(InvitePlayersModalEvents.Hide()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { canInvite, editingLink, friends, friendsError, inviteDisabledMessage, link } = h.props
		const found = h.props.found ?? []
		const typed = model.query.trim().toLowerCase()
		const target =
			model.picked ?? found.find((user) => user.username.toLowerCase() === typed) ?? null

		const face = (user: Person, place: 'found' | 'friend') =>
			Avatar(h, {
				key: `${place}:${user.username}`,
				props: {
					src: user.avatarUrl,
					alt: t(messages.avatarAlt, { username: nameOf(user) }),
					tintBy: user.username,
					size: '1.5rem',
					circle: true,
					noShadow: true,
				},
			})

		const minecraftName = (user: Person) => {
			const name = minecraftNameOf(user)
			return name !== null && h.span.class('min-w-0 truncate text-sm text-secondary').children(name)
		}

		const search = Combobox(h, {
			key: 'search',
			props: {
				open: model.open,
				value: null,
				inputValue: model.query,
				items: found.map((user) => ({ value: user.id, label: nameOf(user) })),
				filter: 'none',
				autoHighlight: true,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.ChangedOpen({ open: true }),
				RequestedClose: () => Message.ChangedOpen({ open: false }),
				Picked: ({ value }) => {
					const user = found.find((each) => each.id === value)
					return user && Message.Picked({ user })
				},
				RequestedInputValue: ({ inputValue, reason }) =>
					reason === 'input-change' || reason === 'input-clear' || reason === 'clear-press'
						? Message.Typed({ query: inputValue })
						: undefined,
				Highlighted: () => undefined,
				Settled: () => undefined,
			},
			view: (combobox) =>
				h.div.class('min-w-0 flex-1').children(
					combobox.inputGroup(h.div).children(
						Input(h, {
							key: 'input',
							value: model.query,
							placeholder: t(messages.searchPlaceholder),
							icon: SearchIcon,
							type: 'search',
							autocomplete: 'off',
							autocorrect: 'off',
							autocapitalize: 'none',
							spellcheck: false,
							wrapperClass: 'w-full',
							input: (input) => combobox.input(input),
						}),
					),
					combobox
						.positioner(h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'))
						.children(
							combobox
								.popup(
									h.div.class(
										'floating-expand flex w-(--anchor-width) flex-col overflow-hidden rounded-lg border border-solid border-(--color-divider-dark) bg-surface-4 shadow-(--shadow-floating)',
									),
								)
								.children(
									combobox
										.empty(h.div.class('p-4 text-center text-sm text-secondary empty:hidden'))
										.children(
											t(h.props.found === null ? messages.searching : messages.noSearchResults),
										),
									combobox
										.list(h.div.class('flex max-h-[300px] flex-col overflow-y-auto empty:hidden'))
										.children(
											combobox.items.map((item) => {
												const user = found.find((each) => each.id === item.value)
												return combobox
													.item({ element: h.div.key(String(item.value)), value: item.value })
													.class(
														'flex min-w-0 cursor-pointer items-center gap-2 bg-surface-4 px-4 py-3 text-left data-[highlighted]:brightness-115',
													)
													.children(
														user !== undefined && face(user, 'found'),
														h.span
															.class('min-w-0 truncate font-semibold text-primary')
															.children(item.label),
														user !== undefined && minecraftName(user),
													)
											}),
										),
								),
						),
				),
		})

		const add = Button(h, {
			type: 'colored',
			color: 'brand',
			disabled: !canInvite || target === null,
		})
			.class('shrink-0')
			.on('click', () => (target === null ? undefined : Message.ClickedAdd({ user: target })))
			.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.add))

		const row = (user: InviteFriend) =>
			h.div
				.key(user.id)
				.class('flex h-10 items-center justify-between gap-3 px-6')
				.children(
					h.a
						.attr('href', user.href)
						.class('inline-flex min-w-0 items-center gap-1.5 text-primary hover:underline')
						.children(
							h.span
								.class('relative flex shrink-0')
								.children(
									face(user, 'friend'),
									user.online &&
										h.span.class(
											'absolute bottom-[1.5px] right-[-1.5px] size-[9px] rounded-full border-[1.5px] border-solid border-surface-2 bg-green',
										),
								),
							h.span.class('min-w-0 truncate text-base font-medium').children(nameOf(user)),
							minecraftName(user),
						),
					user.status === 'added'
						? Button(h, { type: 'quiet', disabled: true }).children(
								CheckIcon(h).attr('aria-hidden', 'true'),
								t(messages.added),
							)
						: user.status === 'pending'
							? Button(h, { type: 'outlined', disabled: !canInvite })
									.on('click', Message.ClickedCancel({ userId: user.id }))
									.children(t(commonMessages.cancelButton))
							: Button(h, { type: 'quiet', disabled: !canInvite })
									.on('click', Message.ClickedInvite({ user }))
									.children(t(messages.invite)),
				)

		const hours =
			link === null
				? 0
				: Math.max(
						1,
						Math.ceil((link.expiresAt - DateTime.toEpochMillis(DateTime.nowUnsafe())) / HOUR),
					)
		const body = h.div.class('flex max-h-[calc(100vh-12rem)] min-h-0 flex-col').children(
			h.div.class('shrink-0 border-0 border-b border-solid border-surface-5 p-6').children(
				h.div.class('flex items-start gap-2').children(
					search,
					canInvite || inviteDisabledMessage === undefined
						? add
						: HoverTip(h, {
								key: 'add',
								labelled: false,
								text: inviteDisabledMessage,
								trigger: h.span.class('inline-flex shrink-0').children(add),
							}),
				),
			),
			h.div.class('relative flex min-h-0 flex-col bg-surface-2').children(
				ScrollFade(h, {
					key: 'friends',
					maxHeight: '25rem',
					content: h.div.class('px-6 py-4').children(
						friendsError !== undefined
							? Admonition(h, {
									type: 'critical',
									header: friendsError.title,
									body: friendsError.text,
								}).class('shadow-none')
							: [
									h.div
										.class('mb-2 text-base font-semibold text-primary')
										.children(t(messages.friendsHeading, { count: friends.length })),
									friends.length === 0
										? h.div
												.class('flex min-h-32 items-center justify-center text-secondary')
												.children(t(messages.noFriends))
										: h.div.class('-mx-6 flex flex-col').children(friends.map(row)),
								],
					),
				}),
			),
			link !== null &&
				h.div.class('shrink-0 border-0 border-t border-solid border-surface-5 p-6').children(
					h.div.class('flex flex-col gap-2').children(
						h.div
							.class('text-base font-semibold text-contrast')
							.children(t(messages.inviteLinkHeading)),
						Button(h, { size: 'lg' })
							.class('w-full !justify-between text-left')
							.on('click', Message.ClickedCopy({ url: link.url }))
							.children(
								h.span
									.class('min-w-0 truncate text-base font-semibold text-primary')
									.children(link.url),
								ClipboardCopyIcon(h)
									.class('size-5 shrink-0 text-secondary')
									.attr('aria-hidden', 'true'),
							),
						h.p.class('m-0 text-base text-primary').children(
							hours < 48
								? t(messages.expiresInHours, { count: hours })
								: t(messages.expiresInDays, { count: Math.ceil(hours / 24) }),
							' ',
							h.button
								.attr('type', 'button')
								.class(
									'cursor-pointer border-0 bg-transparent p-0 text-base font-medium text-blue hover:underline',
								)
								.on('click', Message.ToggledEditor({ open: true }))
								.children(t(messages.editInviteLink)),
						),
					),
				),
		)
		return h.div.class('contents').children(
			NewModal(h, {
				key: 'invite',
				props: {
					open: h.props.open,
					header: h.props.header,
					width: 'min(34rem, calc(100vw - 2rem))',
					maxWidth: '34rem',
					noPadding: true,
					noblur: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: { body },
			}),
			editingLink &&
				link !== null &&
				InviteLinkEditor(h, {
					key: 'editor',
					props: {
						expiresAt: link.expiresAt,
						maxUses: link.maxUses,
						maxUsesLimit: h.props.linkMaxUsesLimit,
						saving: h.props.savingLink,
					},
					onEmit: {
						Saved: (settings) =>
							Message.SavedLink({
								maxAgeSeconds: settings.maxAgeSeconds,
								maxUses: settings.maxUses,
							}),
						Closed: () => Message.ToggledEditor({ open: false }),
					},
				}),
		)
	},
})
