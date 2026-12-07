import OldRadioButtons from '@modrinth/ui/src/components/base/RadioButtons.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { RadioButtons } from './RadioButtons.ts'

const items = ['CLASSIC', 'SLIM']
const label = (item: string) => (item === 'CLASSIC' ? 'Wide' : 'Slim')

test('RadioButtons match the original when one is hovered', () =>
	twin({
		vue: {
			component: OldRadioButtons,
			props: { modelValue: 'SLIM', items, class: '!flex-row flex-wrap' },
			slots: { default: ({ item }: { item: string }) => label(item) },
		},
		effect: (h) =>
			RadioButtons(h, { value: 'SLIM', items, item: label }).class('!flex-row flex-wrap'),
		steps: [{ hover: 'button' }],
	}))
