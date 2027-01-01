import { isCallFailed } from '@amberite/client-runtime/calls'
import {
	EngineFailure,
	PublishFailed,
	SharedInstanceUnavailable,
	type SharedInstanceUnavailableReason,
	SharingUnavailable,
} from '@amberite/contracts/engine'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'
import * as Schema from 'effect/Schema'

const messages = defineMessages({
	unavailableTitle: {
		id: 'instance.shared-instance.unavailable.title',
		defaultMessage: 'Shared instance no longer available',
	},
	notFoundTitle: {
		id: 'instance.shared-instance.unavailable.not-found-title',
		defaultMessage: 'Shared instance unavailable',
	},
	lockedTitle: {
		id: 'instance.shared-instance.unavailable.locked-title',
		defaultMessage: 'Instance locked',
	},
	lockedOwnerTitle: {
		id: 'instance.shared-instance.unavailable.locked-owner-title',
		defaultMessage: 'Instance no longer sharable',
	},
	deletedText: {
		id: 'instance.shared-instance.unavailable.not-found-text',
		defaultMessage:
			'We couldn’t find this shared instance. Your installed content is still on this device.',
	},
	accessRevokedText: {
		id: 'instance.shared-instance.unavailable.access-revoked-text',
		defaultMessage:
			'Your access to the shared instance was revoked. This instance is still available, but it is no longer linked and will no longer receive updates.',
	},
	lockedText: {
		id: 'instance.shared-instance.unavailable.locked-text',
		defaultMessage:
			'This shared instance was locked by the Content Moderation team. It will no longer receive updates from the primary instance and cannot be played.',
	},
	lockedOwnerText: {
		id: 'instance.shared-instance.unavailable.locked-owner-text',
		defaultMessage:
			'The shared instance was locked by the Content Moderation team. You are no longer allowed to push updates or re-share this instance.',
	},
	errorTitle: {
		id: 'instance.shared-instance.error.title',
		defaultMessage: 'Something has gone wrong',
	},
	networkErrorTitle: {
		id: 'instance.shared-instance.network-error.title',
		defaultMessage: 'Network error',
	},
	networkErrorText: {
		id: 'instance.shared-instance.network-error.text',
		defaultMessage: 'Unable to connect to shared instances API',
	},
	ownerBehindTitle: {
		id: 'instance.shared-instance.owner-behind.title',
		defaultMessage: "Couldn't push update",
	},
	ownerBehindText: {
		id: 'instance.shared-instance.owner-behind.text',
		defaultMessage:
			'A newer version was pushed from another Amberite installation. Download it, then try again.',
	},
	fileNotAllowedTitle: {
		id: 'instance.shared-instance.file-not-allowed.title',
		defaultMessage: 'File type not allowed',
	},
	tooLargeTitle: {
		id: 'instance.shared-instance.too-large.title',
		defaultMessage: 'Over the sharing limit',
	},
	unknownFilesTitle: {
		id: 'instance.shared-instance.unknown-files.title',
		defaultMessage: 'Not installed: it has unknown files',
	},
	unknownFilesText: {
		id: 'instance.shared-instance.unknown-files.text',
		defaultMessage:
			"This instance has unknown files that weren't shown to you: {files}. Install it from your library to review them first.",
	},
	limitReachedTitle: {
		id: 'instance.shared-instance.limit-reached.title',
		defaultMessage: 'Shared instance limit reached',
	},
	limitReachedText: {
		id: 'instance.shared-instance.limit-reached.text',
		defaultMessage: "You can't share any more instances.",
	},
})

/** Why something on a share failed, as far as the App says it differently. */
export class ShareFailed extends Schema.TaggedError<ShareFailed>()('ShareFailed', {
	kind: Schema.Literals([
		'deleted',
		'accessRevoked',
		'quarantined',
		'network',
		'ownerBehind',
		'fileNotAllowed',
		'tooLarge',
		'limitReached',
		/** It has unknown files its preview did not show, which `reason` names. */
		'unknownFiles',
		/** The engine or the Core did not answer, or refused for a reason `reason` says. */
		'callFailed',
		'other',
	]),
	reason: Schema.String,
}) {}

const isShareFailed = Schema.is(ShareFailed)
const isUnavailable = Schema.is(SharedInstanceUnavailable)
const isUnreachable = Schema.is(SharingUnavailable)
const isPublishFailed = Schema.is(PublishFailed)
const isEngineFailure = Schema.is(EngineFailure)

const kindOf = (error: Error): ShareFailed['kind'] => {
	if (isCallFailed(error)) return 'callFailed'
	if (isUnavailable(error)) return error.reason
	if (isUnreachable(error)) return 'network'
	if (isPublishFailed(error)) {
		switch (error.kind) {
			case 'ownerBehind':
			case 'fileNotAllowed':
			case 'tooLarge':
			case 'limitReached':
				return error.kind
			default:
				return 'other'
		}
	}
	if (isEngineFailure(error)) {
		switch (error.kind) {
			case 'network':
			case 'sharingApi':
				return 'network'
			case 'shareOwnerBehind':
				return 'ownerBehind'
			case 'shareFileNotAllowed':
				return 'fileNotAllowed'
			case 'shareTooLarge':
				return 'tooLarge'
			case 'shareLimitReached':
				return 'limitReached'
			default:
				return 'other'
		}
	}
	return 'other'
}

/** A failed call on a share, for a command to fail with. */
export const shareFailed = (error: Error) =>
	isShareFailed(error) ? error : new ShareFailed({ kind: kindOf(error), reason: error.message })

/** Why a share stopped working for its instance, as a heading and a sentence. */
export const shareUnavailable = (
	intl: VIntl,
	reason: SharedInstanceUnavailableReason,
	owner: boolean,
): { readonly title: string; readonly text: string } => {
	const t = intl.formatMessage
	switch (reason) {
		case 'deleted':
			return { title: t(messages.notFoundTitle), text: t(messages.deletedText) }
		case 'accessRevoked':
			return { title: t(messages.unavailableTitle), text: t(messages.accessRevokedText) }
		case 'quarantined':
			return {
				title: t(owner ? messages.lockedOwnerTitle : messages.lockedTitle),
				text: t(owner ? messages.lockedOwnerText : messages.lockedText),
			}
	}
}

/** Why something on a share failed, as a heading and a sentence. */
export const shareFailedText = (
	intl: VIntl,
	{ kind, reason }: { readonly kind: ShareFailed['kind']; readonly reason: string },
	owner = false,
): { readonly title: string; readonly text: string } => {
	const t = intl.formatMessage
	switch (kind) {
		case 'deleted':
		case 'accessRevoked':
		case 'quarantined':
			return shareUnavailable(intl, kind, owner)
		case 'network':
			return { title: t(messages.networkErrorTitle), text: t(messages.networkErrorText) }
		case 'ownerBehind':
			return { title: t(messages.ownerBehindTitle), text: t(messages.ownerBehindText) }
		case 'limitReached':
			return { title: t(messages.limitReachedTitle), text: t(messages.limitReachedText) }
		case 'unknownFiles':
			return {
				title: t(messages.unknownFilesTitle),
				text: t(messages.unknownFilesText, { files: reason }),
			}
		case 'fileNotAllowed':
			return { title: t(messages.fileNotAllowedTitle), text: reason }
		case 'tooLarge':
			return { title: t(messages.tooLargeTitle), text: reason }
		case 'callFailed':
		case 'other':
			return { title: t(messages.errorTitle), text: reason }
	}
}

/** The notification that says why something on a share failed. */
export const shareFailedNotification = (
	intl: VIntl,
	failed: { readonly kind: ShareFailed['kind']; readonly reason: string },
	owner = false,
) =>
	NotificationChange.Added({
		notification: {
			...shareFailedText(intl, failed, owner),
			type:
				failed.kind === 'deleted' ||
				failed.kind === 'accessRevoked' ||
				failed.kind === 'quarantined'
					? 'warning'
					: 'error',
		},
	})
