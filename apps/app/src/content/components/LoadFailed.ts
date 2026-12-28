import type { Where } from '@amberite/client-runtime/instances'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import type { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	missing: { id: 'app.instance.missing', defaultMessage: 'This instance doesn’t exist' },
	missingHint: {
		id: 'app.instance.missing-hint',
		defaultMessage: 'It may have been deleted, or the link is out of date.',
	},
	backServers: { id: 'app.instance.missing-back-servers', defaultMessage: 'Back to servers' },
})

/**
 * What an instance's tab shows when its data failed to load under `title`: a missing server with
 * a way back, anything else as its message, with a button when `retry` can load it again. A
 * missing instance shows nothing, as its page goes Home.
 */
export const LoadFailed = <M>(
	h: Html.H<M>,
	intl: VIntl,
	where: Where,
	title: string,
	cause: Cause.Cause<{ readonly _tag: string }>,
	retry?: M,
) => {
	const error = Cause.findErrorOption(cause)
	const missing = Option.isSome(error) && error.value._tag === 'InstanceNotFound'
	if (missing && where._tag === 'Local') return h.div
	if (missing)
		return EmptyState(h, {
			type: 'no-gps',
			heading: intl.formatMessage(messages.missing),
			description: intl.formatMessage(messages.missingHint),
			actions: [
				ButtonLink(h, {
					type: 'colored',
					color: 'brand',
					size: 'lg',
					href: AppRoute.Servers.href(),
				}).children(intl.formatMessage(messages.backServers)),
			],
		})
	if (retry !== undefined)
		return h.div
			.class('flex w-full flex-col items-center justify-center gap-4 p-4')
			.children(
				h.div
					.class('card-surface flex flex-col items-center gap-4 rounded-xl p-6')
					.children(
						h.h2.class('m-0 text-xl font-bold').children(title),
						h.p.class('m-0 text-secondary').children(causeMessage(cause)),
						Button(h, { type: 'colored', color: 'brand' })
							.on('click', retry)
							.children(intl.formatMessage(commonMessages.retryButton)),
					),
			)
	return EmptyState(h, {
		type: 'error',
		heading: title,
		description: causeMessage(cause),
		hidePattern: true,
	})
}
