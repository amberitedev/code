import OldTagItem from '@modrinth/ui/src/components/base/TagItem.vue'
import FabricIcon from '@modrinth/assets/icons/tags/loaders/fabric.svg?component'
import FabricIconView from '@modrinth/assets/icons/tags/loaders/fabric.svg?view'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { TagItem } from './TagItem.ts'

test('a TagItem with an icon matches the original', () =>
	twin({
		vue: { component: OldTagItem, slots: { default: () => [vh(FabricIcon), 'Fabric'] } },
		effect: (h) => TagItem(h).children(FabricIconView(h), 'Fabric'),
	}))

test('a clickable TagItem matches the original', () =>
	twin({
		vue: { component: OldTagItem, props: { action: () => {} }, slots: { default: 'Survival' } },
		effect: (h) => TagItem(h, { onClick: 'clicked' }).children('Survival'),
		steps: [{ hover: 'button' }],
	}))
