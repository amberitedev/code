import XIcon from '@modrinth/assets/icons/x.svg?component'
import XIconView from '@modrinth/assets/icons/x.svg?view'
import OldCapeButton from '@modrinth/ui/src/components/skin/CapeButton.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { CapeButton } from './CapeButton.ts'

// A 64x32 cape texture, red where the cape's back is, so the crop shows.
const texture = (() => {
	const canvas = document.createElement('canvas')
	canvas.width = 64
	canvas.height = 32
	const context = canvas.getContext('2d')
	if (context) {
		context.fillStyle = '#c33'
		context.fillRect(1, 1, 10, 16)
	}
	return canvas.toDataURL()
})()

for (const [name, props] of [
	['equipped', { isEquipped: true }],
	['not selected', { selected: false }],
	['faded', { faded: true }],
] as const) {
	test(`a CapeButton ${name} matches the original`, () =>
		twin({
			vue: { component: OldCapeButton, props: { id: 'c', name: 'Migrator', texture, ...props } },
			effect: (h) =>
				CapeButton(h, { id: 'c', name: 'Migrator', texture, ...props, onSelect: 'selected' }),
			steps: [{ hover: 'button' }],
		}))
}

test('a CapeButton with an icon and text matches the original', () =>
	twin({
		vue: {
			component: OldCapeButton,
			props: { id: 'c', name: undefined, texture },
			slots: { icon: () => vh(XIcon), default: 'None' },
		},
		effect: (h) =>
			CapeButton(h, { id: 'c', name: undefined, texture, icon: XIconView(h), label: 'None' }),
	}))
