import { library } from '@amberite/contracts/app'
import { callOn } from '@amberite/client-runtime/wire'
import { Local } from '@amberite/client-runtime/local'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import type { NotificationInput } from '@amberite/effect-ui/providers/web-notifications'
import { ApiCallError } from '@amberite/shared/errors'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import { libraryInstanceMessages } from '../messages.ts'
import { ListHiddenInstances } from './queries.ts'

const messages = defineMessages({
	hiddenTitle: {
		id: 'app.library.instance-hidden.title',
		defaultMessage: 'Hidden from library',
	},
	hiddenText: {
		id: 'app.library.instance-hidden.text',
		defaultMessage: 'You can show it again in Settings > Behavior.',
	},
})

/** The hidden ids once `instanceId` is hidden (first) or shown. */
export const hideInLibrary = (ids: ReadonlyArray<string>, instanceId: string, hidden: boolean) =>
	hidden
		? [instanceId, ...ids.filter((id) => id !== instanceId)]
		: ids.filter((id) => id !== instanceId)

/**
 * Hides an instance from the account's library, or shows it again. The list shows the change at
 * once and reads itself again after. A failure is the caller's to report (`handleError` before).
 */
export class SetInstanceHidden extends Command.Service<SetInstanceHidden>()(
	'library/SetInstanceHidden',
	{
		args: {
			userId: Schema.NullOr(Schema.String),
			instanceId: Schema.String,
			hidden: Schema.Boolean,
		},
		error: ApiCallError,
		optimistic: ({ userId, instanceId, hidden }) => [
			ListHiddenInstances.patch({ userId }, (ids) => hideInLibrary(ids, instanceId, hidden)),
		],
		invalidates: ({ userId }) => [ListHiddenInstances.entry({ userId })],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			callOn(Local, library.setInstanceHidden),
			(call) =>
				({ instanceId, hidden }) =>
					call({ input: { body: { instance_id: instanceId, hidden } } }),
		),
	)
}

/** The notification `hide` showed once an instance was hidden. */
export const hiddenNotification = (intl: VIntl): NotificationInput => ({
	title: intl.formatMessage(messages.hiddenTitle),
	text: intl.formatMessage(messages.hiddenText),
	type: 'success',
})

/**
 * The instance menu's hide or show entry. `canHide` is whether someone is signed in; the caller
 * runs `SetInstanceHidden` with `hidden` when it is picked.
 */
export const visibilityOption = (
	intl: VIntl,
	{ hidden, canHide }: { readonly hidden: boolean; readonly canHide: boolean },
) =>
	hidden
		? {
				id: 'show_in_library',
				label: intl.formatMessage(libraryInstanceMessages.showInLibrary),
				icon: EyeIcon,
				shown: canHide,
				hidden: false,
			}
		: {
				id: 'hide',
				label: intl.formatMessage(libraryInstanceMessages.hideFromLibrary),
				icon: EyeOffIcon,
				shown: canHide,
				hidden: true,
			}
