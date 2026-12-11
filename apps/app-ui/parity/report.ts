// The run's report: `summary.json` for tools and `index.html` with every capture side by side.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import type { StateResult } from './engine.ts'
import { PAGE_AREA } from './session.ts'

const escape = (text: string) =>
	text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function writeReport(
	dir: string,
	mode: string,
	results: ReadonlyArray<StateResult>,
): string {
	NodeFS.writeFileSync(
		NodePath.join(dir, 'summary.json'),
		JSON.stringify({ mode, results }, null, '\t'),
	)
	const passed = results.filter((r) => r.passed).length
	const rows = results
		.map((result) => {
			const status = result.invalid ? 'invalid' : result.passed ? 'pass' : 'fail'
			const captures = result.captures
				.map((capture) => {
					const images = [capture.files.old, capture.files.new, capture.files.diff]
						.filter((file): file is string => file !== undefined)
						.map(
							(file) => `<a href="${escape(file)}"><img src="${escape(file)}" loading="lazy"></a>`,
						)
						.join('')
					const differences = capture.differences
						.map((d) => `<li><b>${d.kind}</b> ${escape(d.message)}</li>`)
						.join('')
					const notes = capture.notes
						.map((d) => `<li class="warn"><b>${d.kind} (not failed)</b> ${escape(d.message)}</li>`)
						.join('')
					const warnings = capture.warnings
						.map((w) => `<li class="warn">${escape(w)}</li>`)
						.join('')
					return `<section><h3>${escape(capture.label)}</h3><ul>${differences}${notes}${warnings}</ul><div class="images">${images}</div></section>`
				})
				.join('')
			return `<details ${status === 'pass' ? '' : 'open'}><summary class="${status}">${escape(result.name)}${result.area === 'page' ? ' (page area only)' : ''}${result.planted ? ` [${escape(result.planted)}]` : ''}: ${status}${result.invalid ? ` (${escape(result.invalid)})` : ''}</summary>${captures}</details>`
		})
		.join('')
	const file = NodePath.join(dir, 'index.html')
	NodeFS.writeFileSync(
		file,
		`<!doctype html><meta charset="utf-8"><title>Parity ${escape(mode)}</title>
<style>
body{background:#000;color:#fff;font:13px/1.4 system-ui;margin:16px}
summary{cursor:pointer;font-weight:600;padding:4px 0}
.pass{color:#6c6}.fail{color:#f66}.invalid{color:#fc6}
.images{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
img{width:100%}
ul{margin:4px 0;padding-left:16px}
.warn{color:#aaa}
h3{font-size:13px;margin:8px 0 2px}
</style>
<h1>${escape(mode)}: ${passed}/${results.length} passed</h1>
<p>Each capture: old, new, and the pixels that differ in red. A page-area state judges only the page container, <code>${PAGE_AREA.box}</code>, and what pages teleport, <code>${PAGE_AREA.teleports}</code>, plus page-wide errors, storage and effects.</p>
${rows}`,
	)
	return file
}
