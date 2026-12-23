import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { ButtonFrame } from './ButtonFrame.ts'
import type { ButtonNativeType } from './types.ts'

/** A full-width radio row with a check circle on the right. */
export const CheckCircleButton = <M, R = never>(
	h: Html.H<M>,
	{
		checked,
		disabled = false,
		nativeType = 'button',
		children,
	}: {
		readonly checked: boolean
		readonly disabled?: boolean
		readonly nativeType?: ButtonNativeType
		readonly children?: View.Children<M, R>
	},
) =>
	ButtonFrame(h.button, { type: 'quiet', size: 'lg', interaction: 'none', nativeType })
		.disabled(disabled)
		.attrs({ role: 'radio', 'aria-checked': checked ? 'true' : 'false' })
		.class(
			'w-full !justify-between !gap-4 !whitespace-normal !border !border-solid !px-2 !text-left !transition-colors',
			checked
				? '!border-[color-mix(in_srgb,var(--color-contrast)_35%,transparent)] !bg-brand-highlight !text-contrast'
				: '!border-transparent !bg-transparent !text-contrast enabled:hover:!bg-surface-3',
		)
		.children(
			h.span.class('flex min-w-0 flex-1 items-center gap-2').children(children),
			checked
				? h.span
						.key('checked')
						.class(
							'flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-brand-inverted',
						)
						.children(CheckIcon(h).class('size-4').attr('aria-hidden', 'true'))
				: h.span
						.key('unchecked')
						.class('size-6 shrink-0 rounded-full border border-solid border-surface-5'),
		)
