import OldCard from '@modrinth/ui/src/components/base/Card.vue'
import OldChips from '@modrinth/ui/src/components/base/Chips.vue'
import OldCopyCode from '@modrinth/ui/src/components/base/CopyCode.vue'
import OldPaperChannelBadge from '@modrinth/ui/src/components/base/PaperChannelBadge.vue'
import OldTagTagItem from '@modrinth/ui/src/components/base/TagTagItem.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { makeVIntl } from '../../composables/i18n.ts'
import { twin } from '../../testing/twin.ts'
import { Card } from './Card.ts'
import { Chips } from './Chips.ts'
import { CopyCode } from './CopyCode.ts'
import { PaperChannelBadge } from './PaperChannelBadge.ts'
import { TagTagItem } from './TagTagItem.ts'

const intl = makeVIntl('en-US', {})

test('a collapsible Card with a header matches the original, collapsed and opened', () =>
	twin({
		vue: {
			component: OldCard,
			props: { collapsible: true },
			slots: { header: () => vh('h2', 'Title'), default: () => vh('p', 'Body') },
		},
		effect: (h) =>
			Card(h, {
				props: { collapsible: true, hasHeader: true },
				slots: { header: h.h2.children('Title'), default: h.p.children('Body') },
			}),
		steps: [{ click: 'button' }, { click: 'button' }],
	}))

test('a plain Card matches the original', () =>
	twin({
		vue: { component: OldCard, slots: { default: () => vh('p', 'Body') } },
		effect: (h) => Card(h, { slots: { default: h.p.children('Body') } }),
	}))

test('Chips with a selection and a disabled item match the original', () =>
	twin({
		vue: {
			component: OldChips,
			props: {
				items: ['release', 'beta', 'alpha'],
				modelValue: 'beta',
				disabledItems: ['alpha'],
				disabledTooltip: 'Not now',
			},
		},
		effect: (h) =>
			Chips(h, {
				items: ['release', 'beta', 'alpha'],
				selected: 'beta',
				disabledItems: ['alpha'],
				disabledTooltip: 'Not now',
			}),
		steps: [{ hover: 'button' }],
	}))

test('small uncapitalized Chips with nothing selected match the original', () =>
	twin({
		vue: {
			component: OldChips,
			props: { items: ['a', 'b'], size: 'small', capitalize: false, hideCheckmarkIcon: true },
		},
		effect: (h) =>
			Chips(h, {
				items: ['a', 'b'],
				selected: undefined,
				size: 'small',
				capitalize: false,
				hideCheckmarkIcon: true,
			}),
	}))

test('CopyCode matches the original', () =>
	twin({
		vue: { component: OldCopyCode, props: { text: 'abc', displayText: 'ab…' } },
		effect: (h) => CopyCode(h, { props: { text: 'abc', displayText: 'ab…' } }),
		steps: [{ hover: 'button' }],
	}))

for (const channel of ['ALPHA', 'BETA'] as const) {
	test(`a ${channel} PaperChannelBadge matches the original`, () =>
		twin({
			vue: { component: OldPaperChannelBadge, props: { channel, affix: true } },
			effect: (h) => PaperChannelBadge(h, { intl, channel, affix: true }) ?? h.span,
		}))
}

test('TagTagItem for a loader matches the original', () =>
	twin({
		vue: { component: OldTagTagItem, props: { tag: 'fabric', suffix: '0.16' } },
		effect: (h) => TagTagItem(h, { intl, tag: 'fabric', suffix: '0.16' }),
	}))

test('TagTagItem for a category matches the original', () =>
	twin({
		vue: { component: OldTagTagItem, props: { tag: 'adventure', hideNonLoaderIcon: true } },
		effect: (h) => TagTagItem(h, { intl, tag: 'adventure', hideNonLoaderIcon: true }),
	}))
