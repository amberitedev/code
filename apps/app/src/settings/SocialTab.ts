import { Backend } from '@amberite/client-runtime/backend'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import {
	type ActivityPrivacy,
	type FriendPrivacy,
	type InvitePrivacy,
	SocialPreferences,
} from '@amberite/contracts/backend'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Table } from '@amberite/ui/components/base/Table'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Struct from 'effect/Struct'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { nameOf } from '@amberite/ui/utils/names'
import { ActOnFriend } from '../sharing/components/FriendsList.ts'

const messages = defineMessages({
	friendRequestsTitle: {
		id: 'settings.social.friend-requests.title',
		defaultMessage: 'Friend requests',
	},
	friendRequestsDescription: {
		id: 'settings.social.friend-requests.amberite-description',
		defaultMessage: 'Control who can send you friend requests.',
	},
	activityTitle: { id: 'settings.social.activity-status.title', defaultMessage: 'Activity status' },
	activityDescription: {
		id: 'settings.social.activity-status.description',
		defaultMessage: "Control who can see when you're online and what you're playing.",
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
	saving: {
		id: 'settings.social.interaction-source.saving',
		defaultMessage: 'Saving your preferences…',
	},
	unavailable: {
		id: 'settings.social.interaction-source.unavailable',
		defaultMessage: 'Your preferences are currently unavailable.',
	},
	loadingBlocked: {
		id: 'settings.social.blocked-users.loading',
		defaultMessage: 'Loading blocked users…',
	},
	blockedTitle: { id: 'settings.social.blocked-users.title', defaultMessage: 'Blocked users' },
	blockedDescription: {
		id: 'settings.social.blocked-users.amberite-description',
		defaultMessage: 'These are the users you have blocked. They cannot:',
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
		id: 'settings.preferences.update-failed.title',
		defaultMessage: 'Failed to sync settings',
	},
	saveErrorDescription: {
		id: 'settings.preferences.update-failed.amberite-description',
		defaultMessage: 'Your settings could not be saved to your Amberite account. Please try again.',
	},
	loadError: {
		id: 'settings.social.blocked-users.load-error',
		defaultMessage: 'Blocked users could not be loaded.',
	},
	userAvatar: {
		id: 'settings.social.blocked-users.user-avatar',
		defaultMessage: "{username}'s avatar",
	},
	unblockError: {
		id: 'settings.social.blocked-users.unblock-error',
		defaultMessage: 'Failed to unblock user',
	},
	unblockErrorDescription: {
		id: 'settings.social.blocked-users.unblock-error-description',
		defaultMessage: 'An error occurred while unblocking this user. Please try again.',
	},
})

const PreferencesTag = Query.Tag('settings/social-preferences')

/** Who may reach the account and see its activity. */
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

const SocialUpdate = SocialPreferences.mapFields(Struct.map(Schema.optionalKey))

const Message = UiSchema.TaggedEnum({
	Picked: { social: SocialUpdate },
	FailedSave: {},
	ClickedUnblock: { userId: Schema.String },
	Unblocked: {},
	FailedUnblock: {},
	Done: {},
})

export class SetSocialPreferences extends Command.Service<SetSocialPreferences>()(
	'settings/SetSocialPreferences',
	{
		args: {
			userId: Schema.String,
			social: SocialUpdate,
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

/** Who may reach the account and see its activity, and the users it blocked. */
export const SocialTabNoDeps = Html.component({
	name: 'SocialTab',
	props: Schema.Struct({ userId: Schema.String }),
	/** What was picked here, shown over the saved choices, which catch up a moment later. */
	model: Schema.Struct({ picked: SocialUpdate, unblocking: Schema.NullOr(Schema.String) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		preferences: { query: GetSocialPreferences, args: ({ props }) => ({ userId: props.userId }) },
		friends: { query: WatchFriends, args: () => ({}) },
	},
}).make({
	init: () => ({ picked: {}, unblocking: null }),
	update: {
		Picked: ($, { social }) =>
			$.evolve({ picked: { ...$.model.picked, ...social } }).run(
				SetSocialPreferences.make({ userId: $.props.userId, social }).pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: () => Message.FailedSave(),
					}),
				),
			),
		FailedSave: ($) =>
			$.evolve({ picked: () => ({}) }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.saveError),
						text: $.reads.intl.formatMessage(messages.saveErrorDescription),
						type: 'warning',
					},
				}),
			),
		ClickedUnblock: ($, { userId }) =>
			$.evolve({ unblocking: () => userId }).run(
				ActOnFriend.make({ action: 'unblock', userId }).pipe(
					Command.map((result) =>
						result._tag === 'FailedAction' ? Message.FailedUnblock() : Message.Unblocked(),
					),
				),
			),
		Unblocked: ($) => $.evolve({ unblocking: () => null }),
		FailedUnblock: ($) =>
			$.evolve({ unblocking: () => null }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.unblockError),
						text: $.reads.intl.formatMessage(messages.unblockErrorDescription),
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const saved = h.queries.preferences
		const preferences = AsyncResult.isSuccess(saved) ? { ...saved.value, ...model.picked } : null
		const saving = h.isRunning(SetSocialPreferences)
		const locked = saving
			? messages.saving
			: preferences !== null
				? undefined
				: AsyncResult.isFailure(saved)
					? messages.unavailable
					: messages.loading
		const names = {
			everyone: messages.everyone,
			mutual: messages.friendsOfFriends,
			friends: messages.friends,
			none: messages.noOne,
		}
		const choice = <T extends FriendPrivacy | InvitePrivacy | ActivityPrivacy>(
			title: string,
			description: string,
			values: ReadonlyArray<T>,
			value: T | undefined,
			onSelect: (value: T) => typeof Message.Type,
		) =>
			h.div.class('flex flex-col gap-2.5').children(
				h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
				SegmentedControl(h, {
					key: title,
					label: title,
					items: values.map((each) => ({
						value: each,
						label: t(names[each]),
						disabled: locked !== undefined,
						tooltip: locked && t(locked),
					})),
					value: value ?? null,
					onSelect,
				}),
				h.p.class('m-0 text-secondary').children(description),
			)
		// The friends list never fails. Before its first read it is empty, and only `connection` says so.
		const friends = AsyncResult.getOrElse(h.queries.friends, () => null)
		const blocked = friends?.blocked ?? []
		const connection = friends?.connection ?? 'connecting'
		const noRows =
			connection === 'connecting'
				? h.div
						.class('flex items-center gap-2')
						.children(
							SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
							t(messages.loadingBlocked),
						)
				: h.span.children(t(connection === 'online' ? messages.noBlocked : messages.loadError))
		return h.div.class('flex flex-col gap-8').children(
			h.section.class('flex flex-col gap-6').children(
				choice(
					t(messages.friendRequestsTitle),
					t(messages.friendRequestsDescription),
					['everyone', 'mutual', 'none'],
					preferences?.friendPrivacy,
					(friendPrivacy) => Message.Picked({ social: { friendPrivacy } }),
				),
				choice(
					t(messages.activityTitle),
					t(messages.activityDescription),
					['friends', 'none'],
					preferences?.activityPrivacy,
					(activityPrivacy) => Message.Picked({ social: { activityPrivacy } }),
				),
				choice(
					t(messages.invitesTitle),
					t(messages.invitesDescription),
					['everyone', 'friends', 'none'],
					preferences?.sharedInstancesPrivacy,
					(sharedInstancesPrivacy) => Message.Picked({ social: { sharedInstancesPrivacy } }),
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
				h.div.class('card-surface overflow-hidden bg-transparent shadow-none').children(
					ScrollFade(h, {
						maxHeight: '20.5rem',
						size: '0.75rem',
						content: Table(h, {
							noShadow: true,
							noFrame: true,
							columns: [
								{ key: 'user', label: t(messages.userColumn) },
								{ key: 'actions', label: t(messages.actionsColumn), align: 'right', width: '8rem' },
							],
							data: blocked,
							rowKey: 'userId',
							emptyState: [
								h.div
									.class('flex h-40 items-center justify-center px-4 text-center text-secondary')
									.children(noRows),
							],
							cells: {
								user: ({ row }) => [
									h.div.class('flex min-w-0 items-center gap-3').children(
										Avatar(h, {
											key: `blocked-${row.userId}`,
											props: {
												src: row.avatarUrl,
												alt: t(messages.userAvatar, { username: row.username }),
												tintBy: row.username,
												size: '32px',
												circle: true,
												noShadow: true,
											},
										}),
										h.div
											.class('flex min-w-0 flex-col')
											.children(
												h.span.class('truncate font-semibold text-contrast').children(nameOf(row)),
												row.displayName !== null &&
													h.span.class('truncate text-sm text-secondary').children(row.username),
											),
									),
								],
								actions: ({ row }) => [
									h.div.class('flex justify-end').children(
										Button(h, { type: 'outlined', disabled: model.unblocking !== null })
											.attr('aria-label', t(messages.unblockUser, { username: row.username }))
											.on('click', Message.ClickedUnblock({ userId: row.userId }))
											.children(
												model.unblocking === row.userId &&
													SpinnerIcon(h).attr('aria-hidden', 'true'),
												t(messages.unblock),
											),
									),
								],
							},
						}),
					}),
				),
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
