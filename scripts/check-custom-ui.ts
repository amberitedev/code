#!/usr/bin/env node

// Custom UI may shrink but never grow. For each App `.vue` file, counts what the UI kit and the
// theme tokens should cover instead, and fails when a file has more than it had at <base>.
//
//   node scripts/check-custom-ui.ts <base> [file.vue...]
//
// With no files, it checks every App view changed since <base>. CI runs it that way on pull requests.
// oxlint only sees a component's script, so this reads the template and style blocks itself.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'

import { parse } from '@vue/compiler-sfc'

const PALETTE =
	'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'

/** What each count means, and how to find it in a template. */
export const KINDS = {
	'style block': null,
	'raw control': /<(?:button|input|select|textarea)\b/g,
	'arbitrary Tailwind value': /[\w:-]-\[[^\]\s]+\]/g,
	'raw palette color': new RegExp(
		`\\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|decoration|divide|shadow)-(?:${PALETTE})-\\d{2,3}\\b`,
		'g',
	),
	'inline style': /\s:?style=/g,
} as const

type Kind = keyof typeof KINDS
export type Counts = Record<Kind, number>

/** Custom UI in one SFC's source. */
export function count(source: string): Counts {
	const { descriptor } = parse(source)
	const template = descriptor.template?.content ?? ''
	const counts = { 'style block': descriptor.styles.length } as Counts
	for (const [kind, pattern] of Object.entries(KINDS)) {
		if (pattern) counts[kind as Kind] = template.match(pattern)?.length ?? 0
	}
	return counts
}

function atBase(base: string, file: string): string {
	const result = NodeChildProcess.spawnSync('git', ['show', `${base}:${file}`], {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
	return result.status === 0 ? result.stdout : ''
}

function changedViews(base: string): string[] {
	const result = NodeChildProcess.spawnSync(
		'git',
		['diff', '--name-only', '--diff-filter=d', base, 'HEAD', '--', 'apps/app-frontend/src'],
		{ encoding: 'utf8' },
	)
	if (result.status !== 0) throw new Error(`git diff against ${base} failed: ${result.stderr}`)
	return result.stdout.split('\n').filter((file) => file.endsWith('.vue'))
}

if (import.meta.main) {
	const [base, ...listed] = process.argv.slice(2)
	if (!base) throw new Error('usage: node scripts/check-custom-ui.ts <base> [file.vue...]')
	const files = listed.length > 0 ? listed : changedViews(base)
	const grown: string[] = []
	for (const file of files) {
		const now = count(NodeFS.readFileSync(file, 'utf8'))
		const before = atBase(base, file)
		const then = before ? count(before) : null
		for (const kind of Object.keys(KINDS) as Kind[]) {
			const was = then?.[kind] ?? 0
			if (now[kind] > was) grown.push(`${file}: ${kind} ${was} -> ${now[kind]}`)
		}
	}
	if (grown.length > 0) {
		console.error(
			'Custom UI grew. Use a @modrinth/ui component and theme tokens instead:\n' +
				grown.map((line) => `  ${line}`).join('\n'),
		)
		process.exit(1)
	}
}
