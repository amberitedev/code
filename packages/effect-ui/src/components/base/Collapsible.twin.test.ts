import OldCollapsible from '@modrinth/ui/src/components/base/Collapsible.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { Collapsible } from './Collapsible.ts'

const body = 'Debug information'

test('an open Collapsible matches the original', () =>
	twin({
		vue: {
			component: OldCollapsible,
			props: { collapsed: false, class: 'p-3', baseClass: 'w-full', overflowVisible: true },
			slots: { default: () => vh('p', body) },
		},
		effect: (h) =>
			Collapsible(h, {
				props: { collapsed: false, class: 'p-3', baseClass: 'w-full', overflowVisible: true },
				slots: { body: h.p(body) },
			}),
	}))

test('a collapsed Collapsible matches the original', () =>
	twin({
		vue: {
			component: OldCollapsible,
			props: { collapsed: true },
			slots: { default: () => vh('p', body) },
		},
		effect: (h) => Collapsible(h, { props: { collapsed: true }, slots: { body: h.p(body) } }),
	}))
