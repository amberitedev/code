import OldTooltip from '@modrinth/ui/src/components/floating/Tooltip.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { Tooltip } from './Tooltip.ts'

test('Tooltip trigger with non-focusable child gets tabindex and matches the original', () =>
	twin({
		vue: {
			component: OldTooltip,
			props: { placement: 'bottom', class: 'inline-flex' },
			slots: {
				default: () => vh('span', 'Info'),
				popper: () => vh('div', 'Details'),
			},
		},
		effect: (h) =>
			Tooltip(h, {
				props: { placement: 'bottom', class: 'inline-flex' },
				slots: {
					default: h.span.children('Info'),
					popper: h.div.children('Details'),
				},
			}),
		steps: [{ hover: 'span' }, { unhover: 'span' }],
	}))

test('Tooltip trigger with focusable button does not add tabindex and matches the original', () =>
	twin({
		vue: {
			component: OldTooltip,
			props: { theme: 'dismissable-prompt', class: 'flex shrink-0' },
			slots: {
				default: () => vh('button', { type: 'button' }, '?'),
				popper: () => vh('div', 'Help text'),
			},
		},
		effect: (h) =>
			Tooltip(h, {
				props: { theme: 'dismissable-prompt', class: 'flex shrink-0' },
				slots: {
					default: h.button.attr('type', 'button').children('?'),
					popper: h.div.children('Help text'),
				},
			}),
	}))

test('disabled Tooltip trigger matches the original', () =>
	twin({
		vue: {
			component: OldTooltip,
			props: { disabled: true },
			slots: {
				default: () => vh('span', 'Disabled'),
				popper: () => vh('div', 'Hidden'),
			},
		},
		effect: (h) =>
			Tooltip(h, {
				props: { disabled: true },
				slots: {
					default: h.span.children('Disabled'),
					popper: h.div.children('Hidden'),
				},
			}),
	}))
