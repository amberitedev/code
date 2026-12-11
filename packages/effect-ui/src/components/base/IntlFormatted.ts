import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import type { FormatXMLElementFn } from 'intl-messageformat'

import type { MessageDescriptor, MessageValues, VIntl } from '../../composables/i18n.ts'

type Chunk<M, R> = string | View.Content<M, R>

/**
 * A message with tags drawn by the caller, as `<IntlFormatted>` drew its slots:
 *
 * ```ts
 * IntlFormatted(h, {
 *   intl: h.reads.intl,
 *   messageId: messages.signIn, // 'Please <link>sign in</link> to {action}'
 *   values: { action: 'continue' },
 *   tags: { link: (chunks) => h.a.attr('href', url).children(chunks) },
 * })
 * ```
 *
 * A tag name may also stand for a value of the same name, `{link}`, unless `values` has it.
 */
export const IntlFormatted = <M, R = never>(
	h: Html.H<M>,
	options: {
		readonly intl: VIntl
		readonly messageId: MessageDescriptor
		readonly values?: MessageValues
		readonly tags?: Readonly<
			Record<string, (chunks: ReadonlyArray<Chunk<M, R>>) => View.Content<M, R>>
		>
	},
) => {
	const { intl, messageId, values = {}, tags = {} } = options
	// The message as written, formatted once below in the locale it came from.
	const found = intl.raw(messageId.id)
	let message = found?.source || (messageId.defaultMessage ?? messageId.id)
	const target = found?.source ? found.locale : intl.locale
	// Each tag is renamed to a handler name no value uses, so a value and a tag can share a name.
	const handlers: Record<string, FormatXMLElementFn<View.Content<M, R>>> = {}
	for (const [tag, draw] of Object.entries(tags)) {
		const name = tag.startsWith('~') ? tag.slice(1) : tag
		let handler = `intlSlot${Object.keys(handlers).length}`
		while (Object.hasOwn(values, handler)) handler += '_'
		handlers[handler] = (chunks) => draw(chunks)
		message = message
			.replaceAll(`<${name}>`, `<${handler}>`)
			.replaceAll(`</${name}>`, `</${handler}>`)
		if (!Object.hasOwn(values, name))
			message = message.replaceAll(`{${name}}`, `<${handler}></${handler}>`)
	}
	const parts = intl.formatRich<View.Content<M, R>>(
		message,
		{ ...values, ...handlers },
		target,
	) ?? [message]
	return h.span.style({ display: 'contents' }).children(parts)
}
