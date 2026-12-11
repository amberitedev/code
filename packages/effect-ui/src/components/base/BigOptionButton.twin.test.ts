import BoxIcon from '@modrinth/assets/icons/box.svg?component'
import BoxIconView from '@modrinth/assets/icons/box.svg?view'
import OldBigOptionButton from '@modrinth/ui/src/components/base/BigOptionButton.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { BigOptionButton } from './BigOptionButton.ts'

const props = { title: 'Modpack', description: 'Start from a modpack.' }

test('BigOptionButton matches the original when hovered', () =>
	twin({
		vue: { component: OldBigOptionButton, props: { ...props, icon: BoxIcon } },
		effect: (h) => BigOptionButton(h, { ...props, icon: BoxIconView }),
		steps: [{ hover: 'button' }],
	}))

test('a selected BigOptionButton matches the original', () =>
	twin({
		vue: { component: OldBigOptionButton, props: { ...props, icon: BoxIcon, selected: true } },
		effect: (h) => BigOptionButton(h, { ...props, icon: BoxIconView, selected: true }),
	}))

test('a disabled BigOptionButton matches the original when hovered', () =>
	twin({
		vue: { component: OldBigOptionButton, props: { ...props, icon: BoxIcon, disabled: true } },
		effect: (h) => BigOptionButton(h, { ...props, icon: BoxIconView, disabled: true }),
		steps: [{ hover: 'button' }],
	}))
