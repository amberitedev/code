import type { SignInFailed } from '@amberite/contracts/accounts'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import type { VIntl } from '@amberite/effect-ui/composables/i18n'

const messages = defineMessages({
	title: { id: 'app.account.sign-in-failed', defaultMessage: 'Could not sign in' },
	unreachable: {
		id: 'app.account.sign-in-failed.unreachable',
		defaultMessage: 'Could not reach Modrinth. Check your connection and try again.',
	},
	badReply: {
		id: 'app.account.sign-in-failed.bad-reply',
		defaultMessage: 'The browser sent back a sign-in Amberite could not read. Try again.',
	},
	browser: {
		id: 'app.account.sign-in-failed.browser',
		defaultMessage: 'Could not open your browser to sign in.',
	},
	unknown: {
		id: 'app.account.sign-in-failed.unknown',
		defaultMessage: 'Something went wrong while signing in. Try again.',
	},
})

/** The notification for a failed Modrinth sign-in. */
export const signInFailedNotification = (intl: VIntl, { reason }: SignInFailed) =>
	({
		title: intl.formatMessage(messages.title),
		text: intl.formatMessage(messages[reason]),
		type: 'error',
	}) as const
