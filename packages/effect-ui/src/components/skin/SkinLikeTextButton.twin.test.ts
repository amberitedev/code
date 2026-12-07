import PlusIcon from '@modrinth/assets/icons/plus.svg?component'
import PlusIconView from '@modrinth/assets/icons/plus.svg?view'
import OldSkinLikeTextButton from '@modrinth/ui/src/components/skin/SkinLikeTextButton.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { SkinLikeTextButton } from './SkinLikeTextButton.ts'

for (const [name, props] of [
	['plain', {}],
	['selected', { selected: true }],
	['a drop target', { dragActive: true, dropzone: true }],
	['disabled', { disabled: true, dropzone: true }],
] as const) {
	test(`a SkinLikeTextButton ${name} matches the original`, () =>
		twin({
			vue: {
				component: OldSkinLikeTextButton,
				props: { ...props, tooltip: 'Add a skin', class: 'aspect-[31/40] w-48' },
				slots: {
					icon: () => vh(PlusIcon, { class: 'size-8' }),
					default: 'Add a skin',
					subtitle: 'or drop a file',
				},
			},
			effect: (h) =>
				SkinLikeTextButton(h, {
					...props,
					tooltip: 'Add a skin',
					icon: PlusIconView(h).class('size-8'),
					label: 'Add a skin',
					subtitle: 'or drop a file',
					onClick: 'clicked',
				}).class('aspect-[31/40] w-48'),
			steps: [{ hover: 'button' }],
		}))
}
