import type {
	MinecraftAccount,
	NotLinked,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { VIntl } from '@amberite/ui/composables/i18n'

import { minecraftAuthErrors } from './minecraft-sign-in-errors.ts'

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
		defaultMessage:
			'{count, plural, one {Could not link the Minecraft account} other {Could not link # Minecraft accounts}}',
	},
	taken: {
		id: 'app.account.link-failed.taken',
		defaultMessage: 'It already belongs to another Amberite account.',
	},
	linkUnknown: {
		id: 'app.account.link-failed.unknown',
		defaultMessage: 'Something went wrong while linking it. Try again.',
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

/** The notification for a link that failed as a whole. */
export const linkFailedNotification = (
	intl: VIntl,
	failure: SignInFailed | TooManyMinecraftAccounts,
) =>
	({
		title: intl.formatMessage(messages.linkTitle, { count: 1 }),
		text:
			failure._tag === 'TooManyMinecraftAccounts'
				? intl.formatMessage(messages.tooMany, { limit: failure.limit })
				: intl.formatMessage(messages[failure.reason]),
		type: 'error',
	}) as const

/** The notification for the Minecraft accounts that were not linked, named as in the launcher. */
export const notLinkedNotification = (
	intl: VIntl,
	unlinked: ReadonlyArray<NotLinked>,
	launcher: ReadonlyArray<MinecraftAccount>,
) =>
	({
		title: intl.formatMessage(messages.linkTitle, { count: unlinked.length }),
		text: unlinked
			.map(({ id, reason }) => {
				const name = launcher.find((account) => account.id === id)?.name ?? id
				const why =
					reason === null
						? intl.formatMessage(messages.taken)
						: reason === 'unknown'
							? intl.formatMessage(messages.linkUnknown)
							: minecraftAuthErrors[reason].whatHappened
				return `${name}: ${why}`
			})
			.join('\n'),
		type: 'error',
	}) as const
