import OldEventInlineText from '@modrinth/ui/src/components/servers/access/events/EventInlineText.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../../testing/twin.ts'
import { EventInlineText } from './EventInlineText.ts'

test('EventInlineText renders plain text without tooltip attributes when not truncated', () =>
	twin({
		vue: {
			component: OldEventInlineText,
			props: { text: 'fabric-loader', class: 'align-middle font-medium text-contrast' },
		},
		effect: (h) =>
			EventInlineText(h, { text: 'fabric-loader' }).class('align-middle font-medium text-contrast'),
	}))

test('EventInlineText adds truncated tooltip attributes when overflowing a narrow container', () =>
	twin({
		width: 80,
		vue: {
			component: OldEventInlineText,
			props: {
				text: 'a-very-long-version-identifier-that-will-certainly-truncate',
				tooltip: 'Custom full tooltip',
				class: 'block truncate whitespace-nowrap',
			},
		},
		effect: (h) =>
			EventInlineText(h, {
				text: 'a-very-long-version-identifier-that-will-certainly-truncate',
				tooltip: 'Custom full tooltip',
			}).class('block truncate whitespace-nowrap'),
	}))

test('EventInlineText supports numeric text and custom slot children', () =>
	twin({
		vue: {
			component: OldEventInlineText,
			props: { text: 42 },
			slots: { default: () => vh('code', '42 ms') },
		},
		effect: (h) => EventInlineText(h, { text: 42, children: [h.code('42 ms')] }),
	}))
