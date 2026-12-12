/// <reference types="node" />
// A Vite plugin runs in Node at build time, outside any Effect.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFSP from 'node:fs/promises'

import { type Config, optimize } from 'svgo'
import type { XastChild, XastElement, XastRoot } from 'svgo/lib/types'
import type { Plugin } from 'vite'

/** The old App's SVGO setup (apps/app-frontend/vite.config.ts), so an icon's markup matches. */
const SVGO: Config = {
	plugins: [
		{
			name: 'preset-default',
			params: { overrides: { removeViewBox: false, cleanupIds: { minify: false } } },
		},
	],
}

/** SVG tags with a builder on `h`; any other renders through `h.el` in the SVG namespace. */
const BUILDERS = new Set([
	'svg',
	'g',
	'path',
	'circle',
	'ellipse',
	'line',
	'polyline',
	'polygon',
	'rect',
	'tspan',
	'textPath',
	'defs',
	'use',
	'symbol',
	'clipPath',
	'mask',
	'pattern',
	'marker',
	'linearGradient',
	'radialGradient',
	'stop',
	'filter',
	'image',
	'foreignObject',
])

/**
 * Loads `*.svg?view` as an Effect UI view function (see `Icon`), after the same SVGO pass the old
 * App ran, so it renders the DOM the old App's `vite-svg-loader` component did. Each icon is its
 * own module, so a bundle holds only the icons something imports.
 */
export const svgViews = (): Plugin => ({
	name: 'amberite:svg-views',
	enforce: 'pre',
	async load(id) {
		const [path = '', query] = id.split('?', 2)
		if (query !== 'view' || !path.endsWith('.svg')) return
		let root: XastRoot | undefined
		optimize(await NodeFSP.readFile(path, 'utf8'), {
			...SVGO,
			path,
			plugins: [
				...(SVGO.plugins ?? []),
				{
					name: 'amberite-capture',
					fn: (tree) => {
						root = tree
						return null
					},
				},
			],
		})
		const svg = root?.children.find((node) => node.type === 'element' && node.name === 'svg')
		if (svg?.type !== 'element') throw new Error(`${path} has no <svg> root`)
		const view = element(svg)
		return {
			code: `${view.includes('css(') ? CSS : ''}\nexport default (h) => ${view}\n`,
			moduleSideEffects: false,
		}
	},
})

// Vue wrote a static `style` through the element's style object, so the attribute holds the
// browser's serialization of it (`fill: rgb(88, 101, 242);`), not the source text. Only an icon
// with a style gets this; with no document, as in a unit test, the style stays as written.
const CSS = `let scratch
const css = (text) => {
	if (typeof document === 'undefined') return text
	scratch ??= document.createElement('div').style
	scratch.cssText = text
	return scratch.cssText
}`

/** A builder chain for one element. `class` goes through `.class`, which a caller's appends to. */
const element = (node: XastElement): string => {
	// Effect UI sets attributes without a namespace, where `xlink:href` links nothing; SVG 2's
	// `href` does the same job.
	const { class: classes, 'xlink:href': xlinkHref, ...rest } = node.attributes
	const attributes = xlinkHref === undefined ? rest : { ...rest, href: xlinkHref }
	let out =
		node.name === 'text'
			? 'h.svgText'
			: BUILDERS.has(node.name)
				? `h.${node.name}`
				: `h.el(${JSON.stringify(node.name)})`
	const tokens = classes?.split(/\s+/).filter(Boolean) ?? []
	if (tokens.length > 0) out += `.class(${tokens.map((token) => JSON.stringify(token)).join(', ')})`
	const entries = Object.entries(attributes).map(
		([name, value]) =>
			`${JSON.stringify(name)}: ${name === 'style' ? `css(${JSON.stringify(value)})` : JSON.stringify(value)}`,
	)
	if (entries.length > 0) out += `.attrs({ ${entries.join(', ')} })`
	const children = node.children.flatMap(child)
	if (children.length > 0) out += `.children(${children.join(', ')})`
	return out
}

// Text as Vue's template compiler left it: whitespace-only runs dropped, other runs condensed.
const child = (node: XastChild): Array<string> => {
	if (node.type === 'element') return [element(node)]
	if (node.type !== 'text' && node.type !== 'cdata') return []
	if (node.value.trim() === '') return []
	return [JSON.stringify(node.value.replace(/\s+/g, ' '))]
}
