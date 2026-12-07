import OldTabs from '@modrinth/ui/src/components/base/Tabs.vue'
import ListIcon from '@modrinth/assets/icons/list.svg?component'
import ListIconView from '@modrinth/assets/icons/list.svg?view'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { Tabs } from './Tabs.ts'

// Tabs with no tabs draw nothing: each test has tabs, so its `?? h.span` never draws.

test('large Tabs match the original', () =>
	twin({
		vue: {
			component: OldTabs,
			props: {
				value: 'changes',
				size: 'large',
				tabs: [
					{ value: 'changes', label: 'Changes' },
					{ value: 'files', label: 'Files' },
				],
			},
		},
		effect: (h) =>
			Tabs(h, {
				value: 'changes',
				size: 'large',
				tabs: [
					{ value: 'changes', label: 'Changes' },
					{ value: 'files', label: 'Files' },
				],
				onChange: (tab) => String(tab.value),
			}) ?? h.span,
		steps: [{ hover: 'button:nth-child(2)' }],
	}))

test('gray wrapping Tabs with icons and no selection match the original', () =>
	twin({
		vue: {
			component: OldTabs,
			props: {
				value: 'none',
				color: 'gray',
				wrap: true,
				tabs: [
					{ value: 1, label: 'Logs', icon: ListIcon },
					{ value: 2, label: 'Crashes' },
				],
			},
		},
		effect: (h) =>
			Tabs(h, {
				value: 'none',
				color: 'gray',
				wrap: true,
				tabs: [
					{ value: 1, label: 'Logs', icon: ListIconView },
					{ value: 2, label: 'Crashes' },
				],
			}) ?? h.span,
	}))

test('disabled Tabs match the original', () =>
	twin({
		vue: {
			component: OldTabs,
			props: { value: 'a', disabled: true, tabs: [{ value: 'a', label: 'A' }] },
		},
		effect: (h) =>
			Tabs(h, { value: 'a', disabled: true, tabs: [{ value: 'a', label: 'A' }] }) ?? h.span,
	}))
