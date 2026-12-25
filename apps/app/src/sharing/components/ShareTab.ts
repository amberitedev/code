import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import {
	ShareInviteLinks,
	type ShareMember,
	ShareMembers,
	WatchInstance,
} from '@amberite/client-runtime/queries/sharing'
import { SharedInstanceInviteLink } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import {
	initialInvitedPlayersView,
	InvitedPlayersTable,
} from '@amberite/ui/components/sharing/InvitedPlayersTable'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { nameOf } from '@amberite/ui/utils/names'
import { AccountWindows, OpenedSignIn } from '../../account/windows.ts'
import { causeMessage } from '../../causeMessage.ts'
import { CreateInviteLink, newLinkUses, SHARE_MEMBER_LIMIT } from '../invite-links.ts'
import {
	ShareFailed,
	shareFailed,
	shareFailedNotification,
	shareFailedText,
} from '../share-errors.ts'
import { InviteFriendsModal } from './InviteFriendsModal.ts'
import { InviteLinks } from './InviteLinks.ts'
import { PushButton } from './PushButton.ts'
import { RemoveMemberModal, UnlinkToShareModal } from './share-modals.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	emptyHeading: { id: 'app.instance.share.empty.heading', defaultMessage: 'No friends invited' },
	emptyDescription: {
		id: 'app.instance.share.empty.description',
		defaultMessage: 'You can share this instance with your friends!',
	},
	inviteFriends: {
		id: 'app.instance.share.empty.invite-friends-button',
		defaultMessage: 'Invite friends',
	},
	signedOutHeading: {
		id: 'app.instance.share.locked.signed-out-heading',
		defaultMessage: 'Not signed in',
	},
	signedOutDescription: {
		id: 'sharing.tab.signed-out-description',
		defaultMessage: 'Sign in to Amberite to share instances with your friends.',
	},
	signIn: { id: 'app.instance.share.sign-in.button', defaultMessage: 'Sign in' },
	notFound: { id: 'sharing.tab.not-found', defaultMessage: 'This instance is gone.' },
	unableToConnect: {
		id: 'app.instance.share.unable-to-connect.heading',
		defaultMessage: 'Unable to connect',
	},
	unableToConnectDescription: {
		id: 'app.instance.share.unable-to-connect.description',
		defaultMessage:
			'The shared instances service is not accessible at the moment, please try again later',
	},
	inviteFriendsTable: { id: 'app.instance.share.invite-friends', defaultMessage: 'Invite friends' },
})

const Modal = Schema.Literals(['invite', 'unlink', 'remove'])

/** What the members table shows: its search, sort and invite-method filter. */
export const MembersView = Schema.Struct({
	search: Schema.String,
	sortColumn: Schema.Literals(['username', 'joined', 'lastPlayed', 'actions']),
	sortDirection: Schema.Literals(['asc', 'desc']),
	methodFilter: Schema.Literals(['all', 'direct', 'link']),
})

/** The member the owner asked to remove, which stays while the dialog closes. */
const Removing = Schema.Struct({
	userId: Schema.String,
	username: Schema.String,
	avatarUrl: Schema.NullOr(Schema.String),
	method: Schema.Literals(['direct', 'link']),
	/** No one else is invited, so sharing ends with them unless a link still works. */
	last: Schema.Boolean,
	othersPending: Schema.Boolean,
})

const Message = UiSchema.TaggedEnum({
	ClosedModal: {},
	/** `members` is how many people the share reaches already, null for no share yet. */
	ClickedInvite: { members: Schema.NullOr(Schema.Number), unlinkFirst: Schema.Boolean },
	ConfirmedUnlink: {},
	Unlinked: {},
	MadeLink: { link: SharedInstanceInviteLink },
	RevokedLink: { inviteId: Schema.String },
	ChangedMembersView: { view: MembersView },
	ClickedRemove: { member: Removing },
	ConfirmedRemove: {},
	ClickedSignIn: {},
	Acted: {},
	Failed: { error: ShareFailed },
})

/** Whether an invite link is known to still let someone in. */
const linkWorks = (links: AsyncResult.AsyncResult<typeof ShareInviteLinks.success.Type, unknown>) =>
	AsyncResult.isSuccess(links) &&
	links.value.some(
		({ expiration, maxUses, uses }) =>
			DateTime.isGreaterThan(expiration, DateTime.nowUnsafe()) && (maxUses === 0 || uses < maxUses),
	)

const makeLink = (instanceId: string, members: number) =>
	CreateInviteLink.make({
		instanceId,
		maxAgeSeconds: null,
		maxUses: newLinkUses(members),
		replaces: null,
	}).pipe(
		Command.match({
			onSuccess: (link) => Message.MadeLink({ link }),
			onFailure: (error) => Message.Failed({ error }),
		}),
	)

const act = (
	instanceId: string,
	change: Parameters<typeof ShareAction.make>[0]['change'],
	onSuccess: () => typeof Message.Type = () => Message.Acted(),
) =>
	ShareAction.make({ instanceId, change }).pipe(
		Command.match({
			onSuccess,
			onFailure: (error) => Message.Failed({ error }),
		}),
	)

/**
 * An instance's Share tab: who its share reaches and the owner's invite links, with pushing and
 * inviting for its owner. A member unlinks in the Installation settings instead.
 */
export const ShareTabNoDeps = Html.component({
	name: 'ShareTab',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({
		modal: Schema.NullOr(Modal),
		removing: Schema.NullOr(Removing),
		membersView: MembersView,
		/** The link the invite dialog shows, made as it first opens. */
		link: Schema.NullOr(SharedInstanceInviteLink),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instance: { query: WatchInstance, args: ({ props }) => ({ instanceId: props.instanceId }) },
		friends: { query: WatchFriends, args: () => ({}) },
		members: { query: ShareMembers, args: ({ props }) => ({ instanceId: props.instanceId }) },
		links: {
			query: ShareInviteLinks,
			args: ({ props, queries: { instance } }) =>
				AsyncResult.isSuccess(instance) && instance.value?.sharedInstance?.role === 'owner'
					? { instanceId: props.instanceId }
					: undefined,
		},
	},
}).make({
	init: () => ({ modal: null, removing: null, membersView: initialInvitedPlayersView, link: null }),
	update: {
		ClosedModal: ($) => $.evolve({ modal: null }),
		ClickedInvite: ($, { members, unlinkFirst }) =>
			unlinkFirst
				? $.evolve({ modal: 'unlink' })
				: $.model.link !== null && members !== null
					? $.evolve({ modal: 'invite' })
					: $.run(makeLink($.props.instanceId, members ?? 0)),
		ConfirmedUnlink: ($) =>
			$.evolve({ modal: null }).run(
				act($.props.instanceId, { _tag: 'UnlinkModpack' }, () => Message.Unlinked()),
			),
		Unlinked: ($) => $.run(makeLink($.props.instanceId, 0)),
		MadeLink: ($, { link }) => $.evolve({ link, modal: 'invite' }),
		RevokedLink: ($, { inviteId }) =>
			$.model.link?.inviteId === inviteId ? $.evolve({ link: null }) : $.model,
		ChangedMembersView: ($, { view }) => $.evolve({ membersView: view }),
		ClickedRemove: ($, { member }) => $.evolve({ removing: member, modal: 'remove' }),
		ConfirmedRemove: ($) => {
			const removing = $.model.removing
			if (removing === null) return $.model
			const { userId, othersPending } = removing
			return $.evolve({ modal: null }).run(
				act($.props.instanceId, { _tag: 'Remove', userId, othersPending }),
			)
		},
		ClickedSignIn: ($) => $.send(AccountWindows, OpenedSignIn({ required: true })),
		Acted: ($) => $.model,
		Failed: ($, { error }) =>
			$.send(Notifications, shareFailedNotification($.reads.intl, error, true)),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const busy = h.isRunning(ShareAction)
		const linking = h.isRunning(CreateInviteLink)
		const instance = AsyncResult.isSuccess(h.queries.instance)
			? h.queries.instance.value
			: undefined
		const me = AsyncResult.isSuccess(h.queries.friends) ? h.queries.friends.value.userId : undefined
		const signedOut = me === null
		if (instance === undefined) return h.div.class('h-64')
		if (instance === null)
			return EmptyState(h, { type: 'no-search-result', heading: t(messages.notFound) })

		const share = instance.sharedInstance
		const owner = share === null || share.role === 'owner'
		const modals = h.div
			.key('modals')
			.class('contents')
			.children(
				model.modal === 'invite' &&
					model.link !== null &&
					InviteFriendsModal(h, {
						key: 'invite',
						props: {
							instanceId: instance.id,
							name: instance.name,
							link: model.link,
							linkWorks: linkWorks(h.queries.links),
						},
						onEmit: {
							ChangedLink: ({ link }) => Message.MadeLink({ link }),
							CancelledLast: ({ member }) =>
								Message.ClickedRemove({
									member: {
										userId: member.id,
										username: nameOf(member),
										avatarUrl: member.avatarUrl,
										method: member.method,
										last: true,
										othersPending: false,
									},
								}),
							Closed: () => Message.ClosedModal(),
						},
					}),
				UnlinkToShareModal(h, {
					intl: h.reads.intl,
					open: model.modal === 'unlink',
					onHide: Message.ClosedModal(),
					onConfirm: Message.ConfirmedUnlink(),
				}),
				RemoveMemberModal(h, {
					intl: h.reads.intl,
					open: model.modal === 'remove',
					member: model.removing,
					last: (model.removing?.last ?? false) && !linkWorks(h.queries.links),
					onHide: Message.ClosedModal(),
					onConfirm: Message.ConfirmedRemove(),
				}),
			)

		if (signedOut)
			return h.div.children(
				EmptyState(h, {
					heading: t(messages.signedOutHeading),
					description: t(messages.signedOutDescription),
					actions: [
						Button(h, { type: 'colored', color: 'brand', size: 'lg' })
							.on('click', Message.ClickedSignIn())
							.children(UserIcon(h), t(messages.signIn)),
					],
				}),
				modals,
			)

		if (share === null)
			return h.div.children(
				EmptyState(h, {
					type: 'empty',
					heading: t(messages.emptyHeading),
					description: t(messages.emptyDescription),
					actions: [
						Button(h, { type: 'colored', color: 'brand', size: 'lg', disabled: busy || linking })
							.on(
								'click',
								Message.ClickedInvite({
									members: null,
									unlinkFirst: instance.link?._tag === 'ImportedModpack',
								}),
							)
							.children(UserPlusIcon(h), t(messages.inviteFriends)),
					],
				}),
				modals,
			)

		// The owner and the friend who shared it are not members of their own share.
		const others = (value: ReadonlyArray<ShareMember>) =>
			value.filter((member) => member.id !== me && member.id !== share.managerId)
		const members = AsyncResult.match(h.queries.members, {
			onInitial: () => h.div.class('h-64'),
			onFailure: ({ cause }) => {
				const failed = Option.match(Cause.findErrorOption(cause), {
					onNone: () => ({ kind: 'other' as const, reason: causeMessage(cause) }),
					onSome: shareFailed,
				})
				if (failed.kind === 'network')
					return EmptyState(h, {
						type: 'no-connection',
						heading: t(messages.unableToConnect),
						description: t(messages.unableToConnectDescription),
					})
				const { title, text } = shareFailedText(h.reads.intl, failed, owner)
				return EmptyState(h, { type: 'no-search-result', heading: title, description: text })
			},
			onSuccess: ({ value }) => {
				const reached = others(value)
				return InvitedPlayersTable(h, {
					intl: h.reads.intl,
					rows: reached.map((member) => ({
						id: member.id,
						username: nameOf(member),
						avatarUrl: member.avatarUrl,
						joinedAt: member.joinedAt === null ? null : Date.parse(member.joinedAt),
						lastPlayedAt: member.lastPlayed === null ? null : Date.parse(member.lastPlayed),
						method: member.method,
					})),
					view: model.membersView,
					canManage: owner,
					disabled: busy,
					inviteLabel: t(messages.inviteFriendsTable),
					inviteDisabled: linking || reached.length >= SHARE_MEMBER_LIMIT,
					pushUpdate: PushButton(h, {
						key: 'push',
						props: {
							instanceId: instance.id,
							instanceName: instance.name,
							owner,
							disabled: instance.installStage !== 'installed',
						},
					}),
					onView: (view) => Message.ChangedMembersView({ view }),
					onInvite: Message.ClickedInvite({ members: reached.length, unlinkFirst: false }),
					onRemove: (row) =>
						Message.ClickedRemove({
							member: {
								userId: row.id,
								username: row.username,
								avatarUrl: row.avatarUrl,
								method: row.method,
								last: reached.length === 1,
								othersPending: reached.some(
									(other) => other.id !== row.id && other.joinedAt === null,
								),
							},
						}),
				})
			},
		})

		return h.div.class('flex flex-col gap-4').children(
			members,
			owner &&
				InviteLinks(h, {
					key: 'links',
					props: { instanceId: instance.id },
					onEmit: { Revoked: ({ inviteId }) => Message.RevokedLink({ inviteId }) },
				}),
			modals,
		)
	},
})

export const ShareTab = ShareTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchInstance.layer,
			WatchFriends.layer,
			ShareMembers.layer,
			ShareInviteLinks.layer,
			ShareAction.layer,
			CreateInviteLink.layer,
		),
	),
)
