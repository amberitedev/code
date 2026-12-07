import './BasicMarkdownText.css'

import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const scoped = 'data-v-0385a78d'

// The old `renderBasicInlineMarkdown` (@modrinth/utils): inline markdown with links and line breaks,
// no images or strikethrough.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
markdown.disable(['image', 'strikethrough'])
markdown.linkify.set({ fuzzyLink: false, fuzzyIP: false })

type Node<M> = View.Content<M> | string

// The old renderer's XSS filter emptied any other href, such as a relative `x.png`.
const safePrefixes = [
	'http://',
	'https://',
	'mailto:',
	'tel:',
	'data:image/',
	'ftp://',
	'./',
	'../',
	'#',
	'/',
]
const safeHref = (href: string) => {
	const trimmed = href.trim()
	return safePrefixes.some((prefix) => trimmed.startsWith(prefix)) ? trimmed : ''
}

// Builds the elements the old renderer wrote as HTML: text, strong, em, code, br and links, which
// is everything its XSS whitelist let through.
const build = <M>(
	h: Html.H<M>,
	tokens: ReadonlyArray<Token>,
	target: string,
): ReadonlyArray<Node<M>> => {
	const out: Array<Node<M>> = []
	let index = 0
	const until = (close: string) => {
		const start = index + 1
		let depth = 0
		for (index = start; index < tokens.length; index++) {
			const type = tokens[index]?.type
			if (type === tokens[start - 1]?.type) depth++
			else if (type === close && depth-- === 0) break
		}
		return build(h, tokens.slice(start, index), target)
	}
	for (; index < tokens.length; index++) {
		const token = tokens[index]
		if (token === undefined) continue
		switch (token.type) {
			case 'text':
				out.push(token.content)
				break
			case 'softbreak':
			case 'hardbreak':
				out.push(h.br, '\n')
				break
			case 'code_inline':
				out.push(h.code.children(token.content))
				break
			case 'strong_open':
				out.push(h.strong.children(...until('strong_close')))
				break
			case 'em_open':
				out.push(h.em.children(...until('em_close')))
				break
			case 'link_open': {
				const href = safeHref(token.attrGet('href') ?? '')
				out.push(
					h.a
						.attrs({ href, rel: 'noopener nofollow ugc', target: target || undefined })
						.children(...until('link_close')),
				)
				break
			}
		}
	}
	return out
}

/** One line of basic markdown (bold, italics, code, links), with links opening in `target`. */
export const BasicMarkdownText = <M>(
	h: Html.H<M>,
	{ text, target = '_blank' }: { readonly text: string; readonly target?: string },
) =>
	h.span
		.attr(scoped, '')
		.class('basic-markdown-text')
		.children(
			...build(
				h,
				markdown.parseInline(text, {}).flatMap((token) => token.children ?? []),
				target,
			),
		)
