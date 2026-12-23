// Reads Rust source well enough to tell its code from its comments and strings, without a compiler.

type Span = { readonly kind: 'comment' | 'text'; readonly from: number; readonly to: number }

/** Every comment, and every string and character literal (`text`), in order. */
function spans(source: string): ReadonlyArray<Span> {
	const found: Span[] = []
	let i = 0
	while (i < source.length) {
		let end = i + 1
		let kind: Span['kind'] = 'text'
		if (source.startsWith('//', i)) {
			kind = 'comment'
			end = source.indexOf('\n', i)
			if (end < 0) end = source.length
		} else if (source.startsWith('/*', i)) {
			// Block comments nest.
			kind = 'comment'
			let depth = 0
			end = i
			do {
				if (source.startsWith('/*', end)) depth++
				else if (source.startsWith('*/', end)) depth--
				else {
					end++
					continue
				}
				end += 2
			} while (depth > 0 && end < source.length)
		} else if (/^b?r#*"/.test(source.slice(i, i + 260)) && !/\w/.test(source[i - 1] ?? '')) {
			const close = `"${/^b?r(#*)"/.exec(source.slice(i, i + 260))![1]}`
			const closed = source.indexOf(close, source.indexOf('"', i) + 1)
			end = closed < 0 ? source.length : closed + close.length
		} else if (source[i] === '"') {
			end = i + 1
			while (end < source.length && source[end] !== '"') end += source[end] === '\\' ? 2 : 1
			end++
		} else if (source[i] === "'") {
			// A character literal closes within a few characters; a lifetime never does.
			const char = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'])'/u.exec(
				source.slice(i, i + 12),
			)
			if (!char) {
				i++
				continue
			}
			end = i + char[0].length
		} else {
			i++
			continue
		}
		found.push({ kind, from: i, to: end })
		i = end
	}
	return found
}

/**
 * The source with every comment, string and character literal blanked to spaces, keeping its
 * length and line breaks, so code can be searched and braces matched.
 */
export function codeOnly(source: string): string {
	return replaceSpans(source, ({ from, to }) => source.slice(from, to).replace(/[^\n]/g, ' '))
}

/**
 * Whether two versions of a file compile to the same program: they differ only in comments and in
 * how the code is laid out. When unsure, such as over a trailing comma, they do not.
 */
export function sameCode(before: string, after: string): boolean {
	return normalized(before) === normalized(after)
}

const DOC_COMMENT = /^(?:\/\/\/(?!\/)|\/\/!|\/\*\*(?![*/])|\/\*!)/

function normalized(source: string): string {
	const texts: string[] = []
	const code = replaceSpans(source, ({ kind, from, to }) => {
		// Rust compiles a doc comment as an attribute, so where one stands is code. Its words are not.
		if (kind === 'comment') return ` ${DOC_COMMENT.exec(source.slice(from, to))?.[0] ?? ''} `
		texts.push(source.slice(from, to))
		return '\0'
	})
	const laidOut = code
		.replace(/\s+/g, ' ')
		.replace(/(\/\/[/!] )\1+/g, '$1')
		.replace(/ ?([(){}[\];,.]) ?/g, '$1')
	return JSON.stringify([laidOut.trim(), texts])
}

function replaceSpans(source: string, replacement: (span: Span) => string): string {
	let out = ''
	let end = 0
	for (const span of spans(source)) {
		out += source.slice(end, span.from) + replacement(span)
		end = span.to
	}
	return out + source.slice(end)
}
