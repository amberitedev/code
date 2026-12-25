import PaletteIcon from '@modrinth/assets/icons/palette.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Button } from './buttons/Button.ts'

const messages = defineMessages({
	upload: { id: 'instance-icon-picker.upload', defaultMessage: 'Upload' },
	randomize: { id: 'instance-icon-picker.randomize', defaultMessage: 'Randomize' },
	customize: { id: 'instance-icon-picker.customize', defaultMessage: 'Customize' },
})

/**
 * An instance's icon beside the ways to change it. `picture` draws the icon at `100%`, and `onRemove`
 * is left out while there is none to remove.
 */
export const InstanceIconPicker = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		picture,
		randomizing,
		onUpload,
		onRemove,
		onRandomize,
		onCustomize,
	}: {
		readonly intl: VIntl
		readonly picture: View.Content<M, R>
		readonly randomizing: boolean
		readonly onUpload: M
		readonly onRemove?: M | undefined
		readonly onRandomize: M
		readonly onCustomize: M
	},
) =>
	h.div.class('flex items-center gap-2.5').children(
		h.div
			.class('group relative size-[7.75rem] shrink-0')
			.children(
				picture,
				onRemove !== undefined &&
					h.div
						.class(
							'pointer-events-none absolute right-1.5 top-1.5 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
						)
						.children(
							Button(h, { size: 'sm' })
								.class('!p-2')
								.attr('aria-label', intl.formatMessage(commonMessages.removeImageButton))
								.on('click', onRemove)
								.children(XIcon(h)),
						),
			),
		h.div.class('flex flex-col gap-1.5').children(
			Button(h, { type: 'outlined' })
				.on('click', onUpload)
				.children(UploadIcon(h), intl.formatMessage(messages.upload)),
			Button(h, { type: 'outlined', disabled: randomizing })
				.class('disabled:!cursor-default')
				.on('click', onRandomize)
				.children(
					randomizing ? SpinnerIcon(h).key('spinner') : RefreshCwIcon(h).key('refresh'),
					intl.formatMessage(messages.randomize),
				),
			Button(h, { type: 'outlined' })
				.on('click', onCustomize)
				.children(PaletteIcon(h), intl.formatMessage(messages.customize)),
		),
	)
