import { Backend } from '@amberite/client-runtime/backend'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { FriendPrivacy, InvitePrivacy, SocialPreferences } from '@amberite/contracts/backend'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Chips } from '@amberite/ui/components/base/Chips'
import { Table } from '@amberite/ui/components/base/Table'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActOnFriend } from '../sharing/components/FriendsList.ts'

const messages = defineMessages({
	friendRequestsTitle: {
		id: 'settings.social.friend-requests.title',
		defaultMessage: 'Friend requests',
	},
	friendRequestsDescription: {
		id: 'settings.social.friend-requests.description',
		defaultMessage: 'Control who can send you friend requests on Modrinth.',
	},
	invitesTitle: {
		id: 'settings.social.shared-instance-invites.title',
		defaultMessage: 'Shared instance invites',
	},
	invitesDescription: {
		id: 'settings.social.shared-instance-invites.description',
		defaultMessage: 'Control who can send you invites to shared instances.',
	},
	everyone: { id: 'settings.social.interaction-source.everyone', defaultMessage: 'Everyone' },
	friendsOfFriends: {
		id: 'settings.social.interaction-source.friends-of-friends',
		defaultMessage: 'Friends of friends',
	},
	friends: { id: 'settings.social.interaction-source.friends', defaultMessage: 'Friends' },
	noOne: { id: 'settings.social.interaction-source.no-one', defaultMessage: 'No one' },
	loading: {
		id: 'settings.social.interaction-source.loading',
		defaultMessage: 'Loading your preferences…',
	},
	blockedTitle: { id: 'settings.social.blocked-users.title', defaultMessage: 'Blocked users' },
	blockedDescription: {
		id: 'settings.social.blocked-users.description',
		defaultMessage: 'These are the users you have blocked on Modrinth. They cannot:',
	},
	friendRequestsRestriction: {
		id: 'settings.social.blocked-users.restriction.friend-requests',
		defaultMessage: 'Send you friend requests',
	},
	sharedInstancesRestriction: {
		id: 'settings.social.blocked-users.restriction.shared-instances',
		defaultMessage: 'Invite you to shared instances',
	},
	unblock: { id: 'settings.social.blocked-users.unblock', defaultMessage: 'Unblock' },
	userColumn: { id: 'settings.social.blocked-users.column.user', defaultMessage: 'User' },
	actionsColumn: { id: 'settings.social.blocked-users.column.actions', defaultMessage: 'Actions' },
	unblockUser: {
		id: 'settings.social.blocked-users.unblock-user',
		defaultMessage: 'Unblock {username}',
	},
	noBlocked: {
		id: 'settings.social.blocked-users.empty',
		defaultMessage: "You haven't blocked anyone.",
	},
	saveError: {
		id: 'settings.social.save-error',
		defaultMessage: 'Could not save your preferences',
	},
	unblockError: {
		id: 'settings.social.blocked-users.unblock-error',
		defaultMessage: 'Failed to unblock user',
	},
})

const PreferencesTag = Query.Tag('settings/social-preferences')

/** Who may send the account friend requests and shared instance invites. */
class GetSocialPreferences extends Query.Service<GetSocialPreferences>()(
	'settings/GetSocialPreferences',
	{
		args: { userId: Schema.String },
		success: SocialPreferences,
		error: Schema.String,
		tags: [PreferencesTag],
		staleTime: '1 minute',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ userId }) =>
					backend.GetPreferences({ id: userId }).pipe(
						Effect.map(({ social }) => social),
						Effect.mapError((error) => error.message),
					),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	// Chips never empties a choice, so `null` does not arrive.
	PickedFriendPrivacy: { value: Schema.NullOr(FriendPrivacy) },
	PickedInvitePrivacy: { value: Schema.NullOr(InvitePrivacy) },
	ClickedUnblock: { userId: Schema.String },
	Failed: { title: Schema.String, detail: Schema.String },
	Done: {},
})

export class SetSocialPreferences extends Command.Service<SetSocialPreferences>()(
	'settings/SetSocialPreferences',
	{
		args: {
			userId: Schema.String,
			social: Schema.Struct({
				friendPrivacy: Schema.optionalKey(FriendPrivacy),
				sharedInstancesPrivacy: Schema.optionalKey(InvitePrivacy),
			}),
		},
		success: Schema.Void,
		error: Schema.String,
		invalidates: () => [PreferencesTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ userId, social }) =>
					backend.EditPreferences({ id: userId, social }).pipe(
						Effect.asVoid,
						Effect.mapError((error) => error.message),
					),
		),
	)
}

/** Who may reach the account: friend requests, shared instance invites, and blocked users. */
export const SocialTabNoDeps = Html.component({
	name: 'SocialTab',
	props: Schema.Struct({ userId: Schema.String }),
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
	queries: {
		preferences: { query: GetSocialPreferences, args: ({ props }) => ({ userId: props.userId }) },
		friends: { query: WatchFriends, args: () => ({}) },
	},
}).make({
	init: () => null,
	update: {
		PickedFriendPrivacy: ($, { value }) =>
			value === null
				? $.model
				: $.run(
						SetSocialPreferences.make({
							userId: $.props.userId,
							social: { friendPrivacy: value },
						}).pipe(
							Command.match({
								onSuccess: () => Message.Done(),
								onFailure: (detail) =>
									Message.Failed({ title: $.reads.intl.formatMessage(messages.saveError), detail }),
							}),
						),
					),
		PickedInvitePrivacy: ($, { value }) =>
			value === null
				? $.model
				: $.run(
						SetSocialPreferences.make({
							userId: $.props.userId,
							social: { sharedInstancesPrivacy: value },
						}).pipe(
							Command.match({
								onSuccess: () => Message.Done(),
								onFailure: (detail) =>
									Message.Failed({ title: $.reads.intl.formatMessage(messages.saveError), detail }),
							}),
						),
					),
		ClickedUnblock: ($, { userId }) =>
			$.run(
				ActOnFriend.make({ action: 'unblock', userId }).pipe(
					Command.map((result) =>
						result._tag === 'FailedAction'
							? Message.Failed({
									title: $.reads.intl.formatMessage(messages.unblockError),
									detail: result.reason,
								})
							: Message.Done(),
					),
				),
			),
		Failed: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: { title, text: detail, type: 'error' } }),
			),
		Done: ($) => $.model,
	},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const preferences = AsyncResult.isSuccess(h.queries.preferences)
			? h.queries.preferences.value
			: null
		const label = (source: FriendPrivacy | InvitePrivacy) =>
			t(
				{
					everyone: messages.everyone,
					mutual: messages.friendsOfFriends,
					friends: messages.friends,
					none: messages.noOne,
				}[source],
			)
		const choice = <T extends FriendPrivacy | InvitePrivacy>(
			title: string,
			description: string,
			items: ReadonlyArray<T>,
			selected: T | null,
			onInput: (value: T | null) => typeof Message.Type,
		) =>
			h.div.class('flex flex-col gap-2.5').children(
				h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
				Chips(h, {
					items,
					selected,
					onInput,
					formatLabel: label,
					capitalize: false,
					ariaLabel: title,
					...(preferences === null
						? { disabledItems: items, disabledTooltip: t(messages.loading) }
						: {}),
				}),
				h.p.class('m-0 text-secondary').children(description),
			)
		const blocked = AsyncResult.isSuccess(h.queries.friends) ? h.queries.friends.value.blocked : []
		return h.div.class('flex flex-col gap-8').children(
			h.section.class('flex flex-col gap-6').children(
				choice(
					t(messages.friendRequestsTitle),
					t(messages.friendRequestsDescription),
					['everyone', 'mutual', 'none'] as const,
					preferences?.friendPrivacy ?? null,
					(value) => Message.PickedFriendPrivacy({ value }),
				),
				choice(
					t(messages.invitesTitle),
					t(messages.invitesDescription),
					['everyone', 'friends', 'none'] as const,
					preferences?.sharedInstancesPrivacy ?? null,
					(value) => Message.PickedInvitePrivacy({ value }),
				),
			),
			h.section.class('flex flex-col gap-4').children(
				h.div
					.class('flex flex-col gap-1')
					.children(
						h.h2
							.class('m-0 text-lg font-semibold text-contrast')
							.children(t(messages.blockedTitle)),
						h.p.class('m-0 text-secondary').children(t(messages.blockedDescription)),
						h.ul
							.class('m-0 flex list-disc flex-col gap-1 pl-5 text-secondary')
							.children(
								h.li.children(t(messages.friendRequestsRestriction)),
								h.li.children(t(messages.sharedInstancesRestriction)),
							),
					),
				Table(h, {
					columns: [
						{ key: 'user', label: t(messages.userColumn) },
						{ key: 'actions', label: t(messages.actionsColumn), align: 'right', width: '8rem' },
					],
					data: blocked,
					rowKey: 'userId',
					emptyState: [
						h.div
							.class('flex h-40 items-center justify-center px-4 text-center text-secondary')
							.children(t(messages.noBlocked)),
					],
					cells: {
						user: ({ row }) => [
							h.div.class('flex min-w-0 items-center gap-3').children(
								UserAvatar(h, {
									key: `blocked-${row.userId}`,
									src: row.avatarUrl,
									size: '2rem',
								}),
								h.span.class('truncate font-semibold text-contrast').children(row.username),
							),
						],
						actions: ({ row }) => [
							h.div.class('flex justify-end').children(
								Button(h, { type: 'outlined', nativeType: 'button' })
									.attr('aria-label', t(messages.unblockUser, { username: row.username }))
									.on('click', Message.ClickedUnblock({ userId: row.userId }))
									.children(t(messages.unblock)),
							),
						],
					},
				}),
			),
		)
	},
})

export const SocialTab = SocialTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			GetSocialPreferences.layer,
			WatchFriends.layer,
			SetSocialPreferences.layer,
			ActOnFriend.layer,
		),
	),
)
