import OldButton from '@modrinth/ui/src/components/base/buttons/Button.vue'
import OldButtonGroup from '@modrinth/ui/src/components/base/buttons/ButtonGroup.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { Button } from './buttons/Button.ts'
import { ButtonGroup } from './buttons/ButtonGroup.ts'

test('a ButtonGroup of colored buttons matches the original when one is hovered', () =>
	twin({
		vue: {
			component: OldButtonGroup,
			props: { label: 'Play' },
			slots: {
				default: () => [
					vh(OldButton, { type: 'colored' }, () => 'Play'),
					vh(OldButton, { type: 'colored' }, () => 'More'),
					vh(OldButton, { type: 'colored' }, () => 'Last'),
				],
			},
		},
		effect: (h) =>
			ButtonGroup(h, { label: 'Play' }).children(
				Button(h, { type: 'colored' }).children('Play'),
				Button(h, { type: 'colored' }).children('More'),
				Button(h, { type: 'colored' }).children('Last'),
			),
		steps: [{ hover: 'button' }],
	}))
