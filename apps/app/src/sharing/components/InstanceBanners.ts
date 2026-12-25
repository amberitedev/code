import { Engine } from '@amberite/client-runtime/engine'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { GetUsers, WatchAccounts } from '@amberite/client-runtime/queries/desktop'
import { LoadingBars } from '@amberite/client-runtime/queries/playing/LoadingBars'
import { ShareUpdatePreview } from '@amberite/client-runtime/queries/sharing'
import { CoreServers } from '@amberite/client-runtime/servers'
import type { Accounts } from '@amberite/contracts/accounts'
import { Instance, SharedInstanceUnavailableReason } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { CollapsibleAdmonition } from '@amberite/ui/components/base/CollapsibleAdmonition'
import { StackedAdmonitions } from '@amberite/ui/components/base/StackedAdmonitions'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { nameOf } from '@amberite/ui/utils/names'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActionFailed } from '../../playing/commands.ts'
import { coresOf, linkedServers } from '../linked-servers.ts'
import { isUploading, Pushes, uploadedFraction } from '../pushes.ts'
import { shareFailed, shareFailedNotification, shareUnavailable } from '../share-errors.ts'
import { PushButton } from './PushButton.ts'

const messages = defineMessages({
	changesHeader: {
		id: 'app.instance.admonitions.shared-instance.changes-header',
		defaultMessage: "Your changes haven't been shared yet",
	},
	changesBody: {
		id: 'app.instance.admonitions.shared-instance.changes-body',
		defaultMessage: "Your local instance is ahead of the users you've shared it with.",
	},
	serverFailedHeader: {
		id: 'app.instance.admonitions.linked-server.failed-header',
		defaultMessage: "Your server didn't get this instance",
	},
	serverFailedBody: {
		id: 'app.instance.admonitions.linked-server.failed-body',
		defaultMessage:
			'{count, plural, one {{name} could not be updated} other {# servers could not be updated}} from this instance. Push the update to try again.',
	},
	ownerUpdateHeader: {
		id: 'app.instance.admonitions.shared-instance.owner-update-header',
		defaultMessage: 'Update available',
	},
	ownerUpdateBody: {
		id: 'app.instance.admonitions.shared-instance.owner-update-body',
		defaultMessage:
			'You pushed an update to this shared instance from another Amberite installation. Download the latest changes to keep managing it from here.',
	},
	ownerUpdateButton: {
		id: 'app.instance.admonitions.shared-instance.owner-update-button',
		defaultMessage: 'Download update',
	},
	restoredHeader: {
		id: 'app.instance.admonitions.shared-instance.restored-header',
		defaultMessage: 'Only pushed content was downloaded',
	},
	restoredBody: {
		id: 'app.instance.admonitions.shared-instance.restored-body',
		defaultMessage:
			"This instance was restored from the last version you pushed. Anything you hadn't pushed yet, like config changes or content on your other installation, isn't included.",
	},
	wrongAccountHeader: {
		id: 'app.instance.shared-instance-wrong-account.warning-header',
		defaultMessage: 'You are using the wrong Amberite account',
	},
	signedOutHeader: {
		id: 'app.instance.shared-instance-wrong-account.signed-out-header',
		defaultMessage: 'You need to sign in to Amberite',
	},
	signInAs: {
		id: 'app.instance.shared-instance-wrong-account.sign-in-as-label',
		defaultMessage: 'Sign in as',
	},
	memberAccountBody: {
		id: 'app.instance.shared-instance-wrong-account.user-admonition-body-v2',
		defaultMessage: 'to receive updates for this shared instance.',
	},
	ownerAccountBody: {
		id: 'app.instance.shared-instance-wrong-account.owner-admonition-body-v2',
		defaultMessage: "to manage this shared instance. You won't be able to push updates to users.",
	},
	linkedAccount: {
		id: 'app.instance.shared-instance-wrong-account.fallback-username',
		defaultMessage: 'the linked account',
	},
	deleteInstance: { id: 'instance.locked.delete-button', defaultMessage: 'Delete instance' },
})

/** Hides the notice that an instance only came back with what was pushed. */
class DismissRestored extends Command.Service<DismissRestored>()('sharing/DismissRestored', {
	args: { instanceId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.DismissSharedInstanceRestoredNotice({ instanceId })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message }))),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ToggledStack: {},
	ToggledLock: {},
	ChangedPreview: {},
	DismissedUnavailable: {},
	DismissedRestored: {},
	FailedDismiss: { reason: Schema.String },
	ClickedDownload: {},
	ClickedDelete: {},
	Dismissed: {},
})

const InstanceBannersEvents = UiSchema.TaggedEnum({
	/** The owner wants what they pushed from another installation. */
	ReviewUpdate: {},
	Delete: {},
})

/** The share is another account's than the one signed in, null while that is unknown. */
export const isWrongAccount = (
	instance: Instance,
	accounts: AsyncResult.AsyncResult<Accounts, unknown>,
) => {
	const linked = instance.sharedInstance?.linkedUserId ?? null
	return (
		AsyncResult.isSuccess(accounts) && linked !== null && accounts.value.signedIn?.userId !== linked
	)
}

/**
 * What is wrong with an instance's sharing, or waits to be pushed or downloaded, above every tab
 * of its page. The parent keys it by the instance and drops nothing: it hides itself.
 */
export const InstanceBannersNoDeps = Html.component({
	name: 'InstanceBanners',
	props: Schema.Struct({
		instance: Instance,
		/** Why its share could not be read on the last Play. */
		unavailable: Schema.optional(Schema.NullOr(SharedInstanceUnavailableReason)),
	}),
	model: Schema.Struct({
		expanded: Schema.Boolean,
		lockExpanded: Schema.Boolean,
		/** Why the share stopped working. Losing access also unlinks it, so this outlives the share. */
		unavailable: Schema.NullOr(SharedInstanceUnavailableReason),
		unavailableDismissed: Schema.Boolean,
		restoredDismissed: Schema.Boolean,
	}),
	message: Message,
	events: InstanceBannersEvents,
	reads: { intl: I18n, pushes: Pushes },
	queries: {
		accounts: { query: WatchAccounts, args: () => ({}) },
		users: {
			query: GetUsers,
			args: ({ props: { instance }, queries }) => {
				const linked = instance.sharedInstance?.linkedUserId
				return linked && isWrongAccount(instance, queries.accounts) ? { ids: [linked] } : undefined
			},
		},
		preview: {
			query: ShareUpdatePreview,
			args: ({ props: { instance }, queries }) =>
				instance.installStage === 'installed' &&
				AsyncResult.isSuccess(queries.accounts) &&
				queries.accounts.value.signedIn !== null &&
				!isWrongAccount(instance, queries.accounts)
					? { instanceId: instance.id }
					: undefined,
			onChange: () => Message.ChangedPreview(),
		},
		bars: {
			query: LoadingBars,
			args: ({ props, reads }) => (isUploading(reads.pushes, props.instance.id) ? {} : undefined),
		},
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
}).make({
	init: () => ({
		expanded: false,
		lockExpanded: true,
		unavailable: null,
		unavailableDismissed: false,
		restoredDismissed: false,
	}),
	update: {
		ToggledStack: ($) => $.evolve({ expanded: !$.model.expanded }),
		ToggledLock: ($) => $.evolve({ lockExpanded: !$.model.lockExpanded }),
		ChangedPreview: ($) => {
			const { preview } = $.queries
			const { sharedInstance } = $.props.instance
			if (AsyncResult.isSuccess(preview))
				return preview.value === null ? $.model : $.evolve({ unavailable: null })
			const error = AsyncResult.error(preview)
			if (Option.isNone(error)) return $.model
			const failed = shareFailed(error.value)
			switch (failed.kind) {
				case 'deleted':
					// A deleted share never unlinks its members, so without one this person ended it.
					if (sharedInstance === null) return $.model
				// falls through
				case 'accessRevoked':
				case 'quarantined':
					// To its owner a share that is gone is one they no longer share, not one they lost.
					return sharedInstance?.role === 'owner' && failed.kind !== 'quarantined'
						? $.model
						: $.evolve({
								unavailable: failed.kind,
								unavailableDismissed:
									$.model.unavailableDismissed && $.model.unavailable === failed.kind,
							})
				// Without a connection there is nothing to do about it on every page.
				case 'network':
					return $.model
				default:
					return $.send(Notifications, shareFailedNotification($.reads.intl, failed))
			}
		},
		DismissedUnavailable: ($) => $.evolve({ unavailableDismissed: true }),
		DismissedRestored: ($) =>
			$.evolve({ restoredDismissed: true }).run(
				DismissRestored.make({ instanceId: $.props.instance.id }).pipe(
					Command.match({
						onSuccess: () => Message.Dismissed(),
						onFailure: ({ reason }) => Message.FailedDismiss({ reason }),
					}),
				),
			),
		FailedDismiss: ($, { reason }) =>
			$.evolve({ restoredDismissed: false }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		Dismissed: ($) => $.model,
		ClickedDownload: ($) => $.emit(InstanceBannersEvents.ReviewUpdate()),
		ClickedDelete: ($) => $.emit(InstanceBannersEvents.Delete()),
	},
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const { instance } = h.props
		const { accounts, users, preview, cores, servers } = h.queries
		const share = instance.sharedInstance
		const owner = share?.role === 'owner'
		const wrongAccount = isWrongAccount(instance, accounts)
		const manages = owner && !instance.quarantined && instance.installStage === 'installed'
		const unavailable = instance.quarantined
			? 'quarantined'
			: (model.unavailable ?? h.props.unavailable ?? null)
		const failed = linkedServers(instance.id, cores, servers).filter(
			({ linked }) => linked.state === 'failed',
		)
		const push = (key: string) =>
			PushButton(h, {
				key,
				props: {
					instanceId: instance.id,
					instanceName: instance.name,
					owner,
					primary: true,
					disabled: instance.installStage !== 'installed',
				},
			})

		const serverFailed = () => ({
			id: 'linked-server-failed',
			type: 'critical' as const,
			content: Admonition(h, {
				type: 'critical',
				inlineActions: true,
				header: t(messages.serverFailedHeader),
				body: t(messages.serverFailedBody, { count: failed.length, name: failed[0]?.name }),
				actions: [push('push-failed')],
			}),
		})

		const account = () => {
			const user = AsyncResult.isSuccess(users)
				? users.value.find(({ id }) => id === share?.linkedUserId)
				: undefined
			const signedOut = AsyncResult.isSuccess(accounts) && accounts.value.signedIn === null
			return {
				id: 'shared-instance-wrong-account',
				type: 'warning' as const,
				content: Admonition(h, {
					type: 'warning',
					header: t(signedOut ? messages.signedOutHeader : messages.wrongAccountHeader),
					children: [
						h.span.class('flex flex-wrap items-center gap-x-1.5 gap-y-1').children(
							h.span.children(t(messages.signInAs)),
							user === undefined
								? h.span.class('font-semibold').children(t(messages.linkedAccount))
								: h.span
										.class(
											'inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle font-semibold text-contrast',
										)
										.children(
											Avatar(h, {
												key: 'account',
												props: {
													src: user.avatarUrl,
													alt: nameOf(user),
													tintBy: user.id,
													size: '20px',
													circle: true,
													noShadow: true,
												},
											}),
											h.span.class('min-w-0 truncate').children(nameOf(user)),
										),
							h.span.children(t(owner ? messages.ownerAccountBody : messages.memberAccountBody)),
						),
					],
				}),
			}
		}

		const gone = (reason: SharedInstanceUnavailableReason) => {
			const { title, text } = shareUnavailable(intl, reason, owner)
			return {
				id: 'shared-instance-unavailable',
				type: 'warning' as const,
				content:
					reason === 'quarantined'
						? CollapsibleAdmonition(h, {
								type: 'warning',
								header: title,
								expanded: model.lockExpanded,
								onToggle: Message.ToggledLock(),
								body: h.div
									.class(
										'flex flex-col gap-2 bg-bg-orange pb-4 pl-12 pr-4 leading-tight text-contrast/85',
									)
									.children(
										h.span.children(text),
										!owner &&
											h.div
												.class('mt-2')
												.children(
													Button(h, { type: 'colored', color: 'orange', size: 'lg' })
														.on('click', Message.ClickedDelete())
														.children(
															TrashIcon(h).attr('aria-hidden', 'true'),
															t(messages.deleteInstance),
														),
												),
									),
							})
						: Admonition(h, {
								type: 'warning',
								header: title,
								body: text,
								dismissible: true,
								onDismiss: Message.DismissedUnavailable(),
							}),
			}
		}

		const ownerUpdate = () => ({
			id: 'shared-instance-owner-update',
			type: 'info' as const,
			content: Admonition(h, {
				type: 'info',
				inlineActions: true,
				header: t(messages.ownerUpdateHeader),
				body: t(messages.ownerUpdateBody),
				actions: [
					Button(h, { type: 'colored', color: 'blue', size: 'lg' })
						.on('click', Message.ClickedDownload())
						.children(DownloadIcon(h).attr('aria-hidden', 'true'), t(messages.ownerUpdateButton)),
				],
			}),
		})

		const uploaded = isUploading(h.reads.pushes, instance.id)
			? uploadedFraction(h.queries.bars, instance.id)
			: undefined
		const stale = () => ({
			id: 'shared-instance-stale',
			type: 'warning' as const,
			content: Admonition(h, {
				type: 'info',
				inlineActions: true,
				header: t(messages.changesHeader),
				body: t(messages.changesBody),
				progress: uploaded === undefined ? undefined : (uploaded ?? 0),
				waiting: uploaded === null,
				actions: [push('push-stale')],
			}),
		})

		const restored = () => ({
			id: 'shared-instance-restored',
			type: 'info' as const,
			content: Admonition(h, {
				type: 'info',
				header: t(messages.restoredHeader),
				body: t(messages.restoredBody),
				dismissible: true,
				onDismiss: Message.DismissedRestored(),
			}),
		})

		const hasUpdate =
			share?.status === 'updateAvailable' ||
			(AsyncResult.isSuccess(preview) && preview.value?.updateAvailable === true)
		const items = [
			...(failed.length > 0 ? [serverFailed()] : []),
			...(wrongAccount ? [account()] : []),
			...(unavailable !== null && (unavailable === 'quarantined' || !model.unavailableDismissed)
				? [gone(unavailable)]
				: []),
			...(manages && !wrongAccount && hasUpdate ? [ownerUpdate()] : []),
			...(manages && !wrongAccount && share?.status === 'stale' ? [stale()] : []),
			...(manages && share?.restoredFromRemote === true && !model.restoredDismissed
				? [restored()]
				: []),
		]
		return h.div.class(items.length > 0 ? 'pb-4' : 'contents').children(
			StackedAdmonitions(h, {
				intl,
				items,
				expanded: model.expanded,
				onToggle: Message.ToggledStack(),
				onDismissAll: undefined,
			}),
		)
	},
})

export const InstanceBanners = InstanceBannersNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAccounts.layer,
			GetUsers.layer,
			ShareUpdatePreview.layer,
			AccountCores.layer,
			CoreServers.layer,
			DismissRestored.layer,
			LoadingBars.layer,
		),
	),
)
