import OldPageHeader from '@modrinth/ui/src/components/base/page-header/index.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../testing/twin.ts'
import { PageHeader } from './index.ts'

test('PageHeader with all slots matches the original', () =>
	twin({
		vue: {
			component: OldPageHeader,
			props: {
				title: 'Fabric Example',
				summary: 'A lightweight example mod for Fabric.',
			},
			slots: {
				leading: () => vh('div', { class: 'size-16 rounded-xl bg-surface-4' }),
				badges: () => vh('span', { class: 'text-xs' }, 'Approved'),
				metadata: () => vh('span', '1.21.4'),
				actions: () => vh('button', { type: 'button' }, 'Install'),
			},
		},
		effect: (h) =>
			PageHeader(h, {
				title: 'Fabric Example',
				summary: 'A lightweight example mod for Fabric.',
				leading: [h.div.class('size-16 rounded-xl bg-surface-4')],
				badges: [h.span.class('text-xs').children('Approved')],
				metadata: [h.span.children('1.21.4')],
				actions: [h.button.attr('type', 'button').children('Install')],
			}),
	}))

test('PageHeader without divider or padding and with truncated title matches the original', () =>
	twin({
		vue: {
			component: OldPageHeader,
			props: {
				title: 'A very long project title that should truncate cleanly',
				truncateTitle: true,
				divider: false,
				bottomPadding: false,
				disableLineClamp: true,
			},
			slots: {
				summary: () => vh('strong', 'Custom summary'),
			},
		},
		effect: (h) =>
			PageHeader(h, {
				title: 'A very long project title that should truncate cleanly',
				truncateTitle: true,
				divider: false,
				bottomPadding: false,
				disableLineClamp: true,
				summarySlot: [h.strong.children('Custom summary')],
			}),
	}))
