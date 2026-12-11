import OldPageHeaderMetadata from '@modrinth/ui/src/components/base/page-header/metadata/index.vue'
import OldPageHeaderActions from '@modrinth/ui/src/components/base/page-header/page-header-actions.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { PageHeaderMetadata } from './page-header/metadata/index.ts'
import { PageHeaderActions } from './page-header/page-header-actions.ts'

const labels = ['Fabric 0.16.9', 'Minecraft 1.21.1', 'Played 3 hours ago', 'Shared with 4 friends']

// Items with their dividers, as page-header-metadata-item draws them.
test('PageHeaderMetadata hides the divider that starts each row, as the original does', () =>
	twin({
		width: 360,
		vue: {
			component: OldPageHeaderMetadata,
			slots: {
				default: () =>
					labels.map((label) =>
						vh('span', { 'data-page-header-metadata-item': '', class: 'flex gap-2' }, [
							vh('span', { class: 'page-header-metadata-item-divider' }, '|'),
							label,
						]),
					),
			},
		},
		effect: (h) =>
			PageHeaderMetadata(h).children(
				...labels.map((label) =>
					h.span
						.attr('data-page-header-metadata-item', '')
						.class('flex gap-2')
						.children(h.span.class('page-header-metadata-item-divider').children('|'), label),
				),
			),
	}))

test('PageHeaderActions matches the original', () =>
	twin({
		vue: { component: OldPageHeaderActions, slots: { default: 'Play' } },
		effect: (h) => PageHeaderActions(h).children('Play'),
	}))
