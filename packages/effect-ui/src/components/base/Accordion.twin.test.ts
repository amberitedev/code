import OldAccordion from '@modrinth/ui/src/components/base/Accordion.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { Accordion } from './Accordion.ts'

const body = 'Two worlds, one server.'

test('a closed Accordion matches the original, then opens on a click', () =>
	twin({
		vue: {
			component: OldAccordion,
			props: { class: 'w-full' },
			slots: { title: 'Worlds', default: () => vh('p', body) },
		},
		effect: (h) =>
			Accordion(h, {
				props: { class: 'w-full', hasTitle: true },
				slots: { title: 'Worlds', body: h.p(body) },
			}),
		steps: [{ hover: 'button' }, { click: 'button' }],
	}))

test('an open Accordion with a divider matches the original, then closes on a click', () =>
	twin({
		vue: {
			component: OldAccordion,
			props: { openByDefault: true, divider: true },
			slots: { title: 'Advanced', default: () => vh('p', body) },
		},
		effect: (h) =>
			Accordion(h, {
				props: { openByDefault: true, divider: true, hasTitle: true },
				slots: { title: 'Advanced', body: h.p(body) },
			}),
		steps: [{ hover: 'button' }, { click: 'button' }],
	}))

test('a forced-open Accordion with its own button and classes matches the original', () =>
	twin({
		vue: {
			component: OldAccordion,
			props: {
				forceOpen: true,
				overflowVisible: true,
				buttonClass: 'group flex w-full items-center gap-[6px] bg-transparent border-none',
				contentClass: 'pt-2',
			},
			slots: {
				button: () => vh('h3', { class: 'm-0 text-sm' }, 'Friends'),
				summary: () => vh('span', '3 online'),
				default: () => vh('p', body),
			},
		},
		effect: (h) =>
			Accordion(h, {
				props: {
					forceOpen: true,
					overflowVisible: true,
					buttonClass: 'group flex w-full items-center gap-[6px] bg-transparent border-none',
					contentClass: 'pt-2',
					hasButton: true,
				},
				slots: {
					button: h.h3.class('m-0 text-sm').children('Friends'),
					summary: h.span('3 online'),
					body: h.p(body),
				},
			}),
		steps: [{ click: 'button' }],
	}))
