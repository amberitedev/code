import { expect, test } from 'vite-plus/test'

import type { BreadcrumbDefinition } from './context.ts'
import { applyBreadcrumbChange, type BreadcrumbChange } from './create-breadcrumb-manager.ts'

const crumb = (slot: string, label: string) => ({ slot, id: `${slot}:${label}`, label })
const labels = (...changes: ReadonlyArray<BreadcrumbChange>) =>
	changes
		.reduce<ReadonlyArray<BreadcrumbDefinition>>(applyBreadcrumbChange, [])
		.map((entry) => entry.label)

const servers = crumb('root', 'Servers')
const survival = crumb('server', 'Survival')
const files = crumb('tab', 'Files')

test('opening another page in a slot drops the pages that were under the old one', () => {
	const trail = [
		{ _tag: 'Reset', crumb: servers },
		{ _tag: 'Pushed', crumb: survival, parent: 'root' },
		{ _tag: 'Pushed', crumb: files, parent: 'server' },
	] as const
	expect(labels(...trail)).toEqual(['Servers', 'Survival', 'Files'])
	expect(
		labels(...trail, { _tag: 'Pushed', crumb: crumb('server', 'Creative'), parent: 'root' }),
	).toEqual(['Servers', 'Creative'])
})

test('a new slot goes under its parent, or at the end without one', () => {
	const trail = [
		{ _tag: 'Reset', crumb: servers },
		{ _tag: 'Pushed', crumb: survival },
		{ _tag: 'Pushed', crumb: files },
	] as const
	expect(
		labels(...trail, { _tag: 'Pushed', crumb: crumb('browse', 'Mods'), parent: 'root' }),
	).toEqual(['Servers', 'Mods'])
	expect(labels(...trail, { _tag: 'Pushed', crumb: crumb('browse', 'Mods') })).toEqual([
		'Servers',
		'Survival',
		'Files',
		'Mods',
	])
	// A parent no longer shown starts the trail over, as the old manager's lookup did.
	expect(
		labels(...trail, { _tag: 'Pushed', crumb: crumb('version', '1.0'), parent: 'project' }),
	).toEqual(['1.0'])
})

test('a root crumb starts the trail over', () => {
	expect(
		labels(
			{ _tag: 'Reset', crumb: servers },
			{ _tag: 'Pushed', crumb: survival },
			{ _tag: 'Reset', crumb: crumb('root', 'Home') },
		),
	).toEqual(['Home'])
})

test('a new label shows in place, and only for the crumb still shown', () => {
	const trail = [
		{ _tag: 'Reset', crumb: servers },
		{ _tag: 'Pushed', crumb: { ...survival, label: 'Loading' } },
		{ _tag: 'Pushed', crumb: files },
	] as const
	expect(labels(...trail, { _tag: 'Updated', crumb: survival })).toEqual([
		'Servers',
		'Survival',
		'Files',
	])
	expect(
		labels(...trail, { _tag: 'Updated', crumb: { ...crumb('server', 'Creative'), label: 'Gone' } }),
	).toEqual(['Servers', 'Loading', 'Files'])
})
