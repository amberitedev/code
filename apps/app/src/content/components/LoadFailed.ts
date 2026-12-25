import type { Where } from '@amberite/client-runtime/instances'
import { Button } from '@amberite/ui/components/base/buttons/Button'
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
	backHome: { id: 'app.instance.missing-back-home', defaultMessage: 'Back to home' },
	backServers: { id: 'app.instance.missing-back-servers', defaultMessage: 'Back to servers' },
})

/**
 * What an instance's tab shows when its data failed to load under `title`: a missing instance
 * with a way back, anything else as its message, with a button when `retry` can load it again.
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
	if (Option.isSome(error) && error.value._tag === 'InstanceNotFound')
		return EmptyState(h, {
			type: 'no-gps',
			heading: intl.formatMessage(messages.missing),
			description: intl.formatMessage(messages.missingHint),
			actions: [
				h.a
					.attr('href', where._tag === 'Core' ? AppRoute.Servers.href() : AppRoute.Home.href())
					.class(
						'inline-flex h-10 items-center gap-2 rounded-lg bg-brand px-4 font-semibold text-[var(--color-accent-contrast)] no-underline hover:brightness-(--hover-brightness)',
					)
					.children(
						intl.formatMessage(where._tag === 'Core' ? messages.backServers : messages.backHome),
					),
			],
		})
	if (retry !== undefined)
		return h.div
			.class('flex w-full flex-col items-center justify-center gap-4 p-4')
			.children(
				h.div
					.class('card-surface flex flex-col items-center gap-4 rounded-[20px] p-6')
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
