import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { SANDBOX_HELP_URL } from '../../utils/support-links.ts'

const messages = defineMessages({
	title: {
		id: 'unknown-file-sandbox-notice.title',
		defaultMessage: 'Limit mod access with a sandbox',
	},
	description: {
		id: 'unknown-file-sandbox-notice.description',
		defaultMessage:
			'The sandbox isolates Minecraft, limiting mods to your system files, .minecraft, and anything we allow or you allow below. Some mods may not work if the sandbox blocks access they need.',
	},
	learnMore: { id: 'unknown-file-sandbox-notice.learn-more', defaultMessage: 'Learn more' },
})

/** Explains the sandbox beside a warning about an unknown file. */
export const UnknownFileSandboxNotice = <M>(
	h: Html.H<M>,
	{ intl }: { readonly intl: VIntlFormatters },
) =>
	h.div
		.class('flex w-full flex-col gap-1')
		.children(
			h.span.class('font-semibold text-contrast').children(intl.formatMessage(messages.title)),
			h.p.class('m-0 text-primary').children(intl.formatMessage(messages.description)),
			h.a
				.attrs({ href: SANDBOX_HELP_URL, target: '_blank', rel: 'noopener noreferrer' })
				.class('flex w-fit items-center gap-1.5 font-medium text-link hover:underline')
				.children(
					`${intl.formatMessage(messages.learnMore)} `,
					ExternalIcon(h).class('size-4').attr('aria-hidden', 'true'),
				),
		)
