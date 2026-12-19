// The page a person reads: every state's old, new and red pictures side by side, failures first.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import type { PieceDiff } from './compare.ts'
import type { State } from './states.ts'

export interface Result {
	readonly state: State
	readonly margin: number
	readonly ratio: number
	readonly looks: boolean
	readonly pieces: PieceDiff
	readonly acts: boolean
	readonly steps: ReadonlyArray<string>
	readonly files: { readonly old: string; readonly new: string; readonly diff: string }
}

const escape = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!,
	)

/** Writes `report.html` in `dir` and answers its path. */
export function writeReport(dir: string, results: ReadonlyArray<Result>): string {
	const passes = (result: Result) => result.looks && result.pieces.pass && result.acts
	const sorted = [...results].sort(
		(a, b) => Number(passes(a)) - Number(passes(b)) || b.ratio - a.ratio,
	)
	const image = (path: string, label: string) =>
		`<figure><img loading="lazy" src="${NodeURL.pathToFileURL(path).href}?${Date.now()}"><figcaption>${label}</figcaption></figure>`
	const cards = sorted
		.map((result) => {
			const notes = [
				...result.steps,
				...result.pieces.counts.map((count) => `count: ${count}`),
				...(result.pieces.missing.length > 0
					? [`old has, new lacks: ${result.pieces.missing.slice(0, 10).join(', ')}`]
					: []),
			]
			return `<section class="${passes(result) ? 'pass' : 'fail'}">
<h2>${escape(result.state.id)} <span>${passes(result) ? 'pass' : 'fail'}</span></h2>
<p class="checks">Looks ${(result.ratio * 100).toFixed(1)}% different (margin ${(result.margin * 100).toFixed(0)}%) · Pieces ${result.pieces.pass ? 'same' : 'differ'} · Acts ${result.acts ? 'same' : 'differ'}</p>
${notes.length > 0 ? `<ul>${notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul>` : ''}
<div class="pictures">${image(result.files.old, 'Old')}${image(result.files.new, 'New')}${image(result.files.diff, 'Difference in red')}</div>
</section>`
		})
		.join('\n')
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Screen parity</title>
<style>
body{background:#16181c;color:#e6e6e6;font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;margin:24px;font-variant-numeric:tabular-nums}
h1{font-size:20px}section{border-top:1px solid #2c2f36;padding:16px 0}h2{font-size:16px;margin:0 0 4px}
h2 span{font-size:12px;padding:2px 8px;border-radius:99px;margin-left:8px}.pass h2 span{background:#1f3b2c;color:#7ee2a8}.fail h2 span{background:#4a1f1f;color:#ff9b9b}
.checks{color:#a0a4ad;margin:0 0 8px}ul{margin:0 0 8px;color:#c9ccd3;font-size:13px}
.pictures{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}figure{margin:0}img{width:100%;border:1px solid #2c2f36}figcaption{font-size:12px;color:#a0a4ad}
</style></head><body>
<h1>Screen parity: ${results.filter(passes).length} of ${results.length} states pass</h1>
${cards}
</body></html>`
	const path = NodePath.join(dir, 'report.html')
	NodeFS.writeFileSync(path, html)
	return path
}
