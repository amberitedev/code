import { Schema } from 'effect'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { VIntl } from '../composables/i18n.ts'

// A formatter is functions, so two are the same only when they are the same object.
const VIntlSchema = Schema.declare(
	(input: unknown): input is VIntl => typeof input === 'object' && input !== null,
)

/**
 * The formatter as a shared key. A component lists it in `reads` and formats in its view, so it
 * renders again when the locale changes:
 *
 * ```ts
 * reads: { intl: I18n },
 * view: (h) => h.span(h.reads.intl.formatMessage(messages.title)),
 * ```
 */
export const I18n = Component.sharedKey({ name: 'I18n', schema: VIntlSchema })

/**
 * Gives everything `view` draws the formatter `intl`. The App root keeps the current one and
 * passes a new one when the locale changes. It adds no element.
 */
export const ProvideI18n = Html.component({
	name: 'I18n',
	props: Schema.Struct({ intl: VIntlSchema }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	shares: { key: I18n, value: ({ props }) => props.intl, schema: VIntlSchema },
}).make({
	init: () => null,
	update: ($) => $.model,
	parts: () => ({}),
})
