import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	header: {
		id: 'servers.setup.uploading-modpack.header',
		defaultMessage: 'Uploading modpack',
	},
	warning: {
		id: 'servers.setup.upload-warning',
		defaultMessage: "Please don't close this page while uploading.",
	},
})

/** Says a modpack is on its way to a Core. The Core's upload reports no progress to show. */
export const UploadingPack = <M>(h: Html.H<M>, { intl }: { readonly intl: VIntl }) =>
	h.div
		.class('flex flex-col gap-2.5')
		.attr('role', 'status')
		.children(
			h.span.class('font-semibold text-contrast').children(intl.formatMessage(messages.header)),
			h.p.class('m-0 leading-6 text-primary').children(intl.formatMessage(messages.warning)),
		)
