import type {
	MinecraftAccountTaken,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { VIntl } from '@amberite/ui/composables/i18n'

const messages = defineMessages({
	title: { id: 'app.account.sign-in-failed', defaultMessage: 'Could not sign in' },
	unreachable: {
		id: 'app.account.sign-in-failed.amberite-unreachable',
		defaultMessage: 'Could not reach Amberite. Check your connection and try again.',
	},
	refused: {
		id: 'app.account.sign-in-failed.refused',
		defaultMessage: 'Minecraft did not confirm that this account is yours. Try again.',
	},
	locked: {
		id: 'app.account.sign-in-failed.locked',
		defaultMessage: 'This Amberite account is locked.',
	},
	unknown: {
		id: 'app.account.sign-in-failed.unknown',
		defaultMessage: 'Something went wrong while signing in. Try again.',
	},
	linkTitle: {
		id: 'app.account.link-failed',
		defaultMessage: 'Could not link the Minecraft account',
	},
	taken: {
		id: 'app.account.link-failed.taken',
		defaultMessage: '{name} already belongs to another Amberite account.',
	},
	tooMany: {
		id: 'app.account.link-failed.too-many',
		defaultMessage: 'An Amberite account can have at most {limit} Minecraft accounts.',
	},
})

/** The notification for a failed Amberite sign-in. */
export const signInFailedNotification = (intl: VIntl, { reason }: SignInFailed) =>
	({
		title: intl.formatMessage(messages.title),
		text: intl.formatMessage(messages[reason]),
		type: 'error',
	}) as const

/** The notification for a Minecraft account that was not linked. */
export const linkFailedNotification = (
	intl: VIntl,
	failure: SignInFailed | MinecraftAccountTaken | TooManyMinecraftAccounts,
) =>
	({
		title: intl.formatMessage(messages.linkTitle),
		text:
			failure._tag === 'TooManyMinecraftAccounts'
				? intl.formatMessage(messages.tooMany, { limit: failure.limit })
				: failure._tag === 'MinecraftAccountTaken'
					? intl.formatMessage(messages.taken, { name: failure.username })
					: intl.formatMessage(messages[failure.reason]),
		type: 'error',
	}) as const
