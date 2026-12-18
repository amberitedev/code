import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ShareMembers, WatchInstance } from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { IconButton } from '@amberite/effect-ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { UserAvatar } from '@amberite/effect-ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import UserXIcon from '@modrinth/assets/icons/user-x.svg?view'
import * as Cause from 'effect/Cause'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InviteFriendsModal } from './InviteFriendsModal.ts'
import { InviteLinks } from './InviteLinks.ts'
import { PublishModal } from './PublishModal.ts'
import { ShareAction } from './ShareAction.ts'
import { UpdateButton } from './UpdateButton.ts'
import { UpdateModal } from './UpdateModal.ts'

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
	members: { id: 'sharing.tab.members', defaultMessage: 'Members' },
	owner: { id: 'sharing.tab.owner', defaultMessage: 'You own this shared instance.' },
	member: {
		id: 'sharing.tab.member',
		defaultMessage: 'A friend shares this instance with you. Their updates reach you here.',
	},
	invited: { id: 'sharing.tab.invited', defaultMessage: 'Invited' },
	remove: { id: 'sharing.tab.remove', defaultMessage: 'Remove {name}' },
	removeTitle: {
		id: 'app.instance.share.remove-user-modal.remove-button',
		defaultMessage: 'Revoke access',
	},
	removeDescription: {
		id: 'app.instance.share.remove-user-modal.warning-body',
		defaultMessage:
			"If you revoke {username}'s access to this shared instance, you'll need to invite them again before they can receive updates.",
	},
	pushUpdate: { id: 'sharing.tab.push-update', defaultMessage: 'Push update' },
	stopSharing: { id: 'sharing.tab.stop-sharing', defaultMessage: 'Stop sharing' },
	stopSharingDescription: {
		id: 'sharing.tab.stop-sharing-description',
		defaultMessage:
			'Everyone you shared this instance with loses access to its updates. Your instance stays as it is.',
	},
	leave: { id: 'sharing.tab.leave', defaultMessage: 'Leave' },
	leaveTitle: { id: 'sharing.tab.leave-title', defaultMessage: 'Leave shared instance' },
	leaveDescription: {
		id: 'sharing.tab.leave-description',
		defaultMessage:
			'You stop getting its updates. The instance and its files stay on this computer.',
	},
	failed: { id: 'sharing.tab.failed', defaultMessage: 'Could not change the shared instance' },
	signInNotPorted: {
		id: 'sharing.tab.sign-in-not-ported',
		defaultMessage: 'Signing in is not ported yet',
	},
})

const Modal = Schema.Literals(['invite', 'publish', 'update', 'stop', 'leave'])

/** A member the owner asked to remove, until they confirm. */
const Removing = Schema.Struct({
	userId: Schema.String,
	username: Schema.String,
	othersPending: Schema.Boolean,
})

const Message = UiSchema.TaggedEnum({
	Opened: { modal: Modal },
	ClosedModal: {},
	ConfirmedStop: {},
	ConfirmedLeave: { sharedInstanceId: Schema.String },
	ClickedRemove: { member: Removing },
	ConfirmedRemove: {},
	ClickedSignIn: {},
	Acted: {},
	FailedAction: { reason: Schema.String },
})

/**
 * An instance's Share tab: who its share reaches and the owner's invite links, with pushing,
 * inviting and stopping for its owner, and updating and leaving for a member.
 */
export const ShareTabNoDeps = Html.component({
	name: 'ShareTab',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({ modal: Schema.NullOr(Modal), removing: Schema.NullOr(Removing) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instance: { query: WatchInstance, args: ({ props }) => ({ instanceId: props.instanceId }) },
		friends: { query: WatchFriends, args: () => ({}) },
		members: { query: ShareMembers, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => ({ modal: null, removing: null }),
	update: {
		Opened: ($, { modal }) => $.evolve({ modal }),
		ClosedModal: ($) => $.evolve({ modal: null, removing: null }),
		ConfirmedStop: ($) =>
			$.run(ShareAction.make({ instanceId: $.props.instanceId, change: { _tag: 'StopSharing' } })),
		ConfirmedLeave: ($, { sharedInstanceId }) =>
			$.run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'Leave', sharedInstanceId },
				}),
			),
		ClickedRemove: ($, { member }) => $.evolve({ removing: member }),
		ConfirmedRemove: ($) => {
			const removing = $.model.removing
			if (removing === null) return $.model
			const { userId, othersPending } = removing
			return $.evolve({ removing: null }).run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'Remove', userId, othersPending },
				}),
			)
		},
		// PORT: the sign-in flow, which the account pages bring.
		ClickedSignIn: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.signInNotPorted),
						type: 'info',
						autoCloseMs: 5000,
					},
				}),
			),
		Acted: ($) => $.model,
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.failed),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const busy = h.isRunning(ShareAction)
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
		const modals = [
			model.modal === 'invite' &&
				InviteFriendsModal(h, {
					key: 'invite',
					props: { instanceId: instance.id, name: instance.name },
					onEmit: { Closed: () => Message.ClosedModal() },
				}),
			model.modal === 'publish' &&
				PublishModal(h, {
					key: 'publish',
					props: { instanceId: instance.id },
					onEmit: { Closed: () => Message.ClosedModal() },
				}),
			model.modal === 'update' &&
				UpdateModal(h, {
					key: 'update',
					props: { instanceId: instance.id },
					onEmit: { Closed: () => Message.ClosedModal() },
				}),
			ConfirmModal(h, {
				key: 'stop',
				props: {
					open: model.modal === 'stop',
					title: t(messages.stopSharing),
					description: t(messages.stopSharingDescription),
					proceedIcon: UnlinkIcon,
					proceedLabel: t(messages.stopSharing),
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedStop(),
					Hide: () => Message.ClosedModal(),
					AfterHide: () => undefined,
				},
			}),
			ConfirmModal(h, {
				key: 'remove',
				props: {
					open: model.removing !== null,
					title: t(messages.removeTitle),
					description: t(messages.removeDescription, {
						username: model.removing?.username ?? '',
					}),
					proceedIcon: UserXIcon,
					proceedLabel: t(messages.removeTitle),
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedRemove(),
					Hide: () => Message.ClosedModal(),
					AfterHide: () => undefined,
				},
			}),
			share !== null &&
				ConfirmModal(h, {
					key: 'leave',
					props: {
						open: model.modal === 'leave',
						title: t(messages.leaveTitle),
						description: t(messages.leaveDescription),
						proceedIcon: LogOutIcon,
						proceedLabel: t(messages.leave),
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedLeave({ sharedInstanceId: share.id }),
						Hide: () => Message.ClosedModal(),
						AfterHide: () => undefined,
					},
				}),
		]

		if (signedOut)
			return EmptyState(h, {
				heading: t(messages.signedOutHeading),
				description: t(messages.signedOutDescription),
				actions: [
					Button(h, { type: 'colored', color: 'brand', size: 'lg' })
						.on('click', Message.ClickedSignIn())
						.children(UserIcon(h), t(messages.signIn)),
				],
			})

		if (share === null)
			return h.div.children(
				EmptyState(h, {
					type: 'empty',
					heading: t(messages.emptyHeading),
					description: t(messages.emptyDescription),
					actions: [
						Button(h, { type: 'colored', color: 'brand', size: 'lg' })
							.on('click', Message.Opened({ modal: 'invite' }))
							.children(UserPlusIcon(h), t(messages.inviteFriends)),
					],
				}),
				...modals,
			)

		const actions = owner
			? [
					Button(h, { disabled: busy })
						.on('click', Message.Opened({ modal: 'stop' }))
						.children(UnlinkIcon(h), t(messages.stopSharing)),
					Button(h, {})
						.on('click', Message.Opened({ modal: 'publish' }))
						.children(UploadIcon(h), t(messages.pushUpdate)),
					Button(h, { type: 'colored', color: 'brand' })
						.on('click', Message.Opened({ modal: 'invite' }))
						.children(UserPlusIcon(h), t(messages.inviteFriends)),
				]
			: [
					Button(h, { disabled: busy })
						.on('click', Message.Opened({ modal: 'leave' }))
						.children(LogOutIcon(h), t(messages.leave)),
					UpdateButton(h, {
						key: 'update',
						props: { instanceId: instance.id },
						onEmit: { Clicked: () => Message.Opened({ modal: 'update' }) },
					}),
				]

		const members = AsyncResult.match(h.queries.members, {
			onInitial: () => h.div.class('h-32'),
			onFailure: ({ cause }) =>
				EmptyState(h, {
					type: 'no-connection',
					heading: t(messages.unableToConnect),
					description: Cause.pretty(cause),
				}),
			onSuccess: ({ value }) =>
				h.ul.class('m-0 flex list-none flex-col gap-1 p-0').children(
					value.map((member) =>
						h.li
							.key(member.id)
							.class('flex items-center gap-3 rounded-xl bg-surface-3 px-4 py-2')
							.children(
								UserAvatar(h, {
									key: member.id,
									src: member.avatarUrl,
									grayscale: !member.joined,
								}),
								h.span
									.class('min-w-0 flex-1 truncate font-medium text-contrast')
									.children(member.username),
								!member.joined &&
									h.span.class('text-sm text-secondary').children(t(messages.invited)),
								owner &&
									member.id !== me &&
									IconButton(h, {
										label: t(messages.remove, { name: member.username }),
										type: 'quiet',
										disabled: busy,
									})
										.on(
											'click',
											Message.ClickedRemove({
												member: {
													userId: member.id,
													username: member.username,
													othersPending: value.some(
														(other) => other.id !== member.id && !other.joined,
													),
												},
											}),
										)
										.children(UserXIcon(h)),
							),
					),
				),
		})

		return h.div
			.class('flex flex-col gap-4')
			.children(
				h.div
					.class('flex flex-wrap items-center gap-2')
					.children(
						h.div
							.class('flex min-w-0 flex-1 flex-col')
							.children(
								h.h2.class('m-0 text-lg font-semibold text-contrast').children(t(messages.members)),
								h.span
									.class('text-sm text-secondary')
									.children(t(owner ? messages.owner : messages.member)),
							),
						...actions,
					),
				members,
				owner && InviteLinks(h, { key: 'links', props: { instanceId: instance.id } }),
				...modals,
			)
	},
})

export const ShareTab = ShareTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WatchInstance.layer, WatchFriends.layer, ShareMembers.layer, ShareAction.layer),
	),
)
