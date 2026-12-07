import OldAvatar from '@modrinth/ui/src/components/base/Avatar.vue'
import { test } from 'vite-plus/test'

import { CachedIcon } from '../../composables/use-cached-icon.ts'
import { twin } from '../../testing/twin.ts'
import { Avatar } from './Avatar.ts'

// A 40x40 opaque PNG, so it loads without the network and is not pixel art.
const canvas = document.createElement('canvas')
canvas.width = 40
canvas.height = 40
const context = canvas.getContext('2d')
if (context) {
	context.fillStyle = '#1bd96a'
	context.fillRect(0, 0, 40, 40)
}
const image = canvas.toDataURL('image/png')

// The placeholder is drawn at 72px or more: below it the radius is 16/96 of the size, which the
// old build minified to 0.166667, a hundred-thousandth of a pixel off the source the twin compiles.
const cases: ReadonlyArray<Record<string, unknown>> = [
	{ size: '6rem' },
	{ size: 'md', circle: true },
	{ tintBy: 'survival', noShadow: true, raised: true, size: 'lg' },
	{ src: image, alt: 'Icon', size: '3rem' },
	{ src: image, circle: true, padTransparentCorners: true, loading: 'lazy' },
]

for (const props of cases) {
	test(`Avatar ${JSON.stringify(props).slice(0, 80)} matches the original`, () =>
		twin({
			vue: { component: OldAvatar, props: { ...props, class: 'extra' } },
			effect: (h) => Avatar(h, { props: { ...props, class: 'extra' } }),
			layer: CachedIcon.passthrough,
		}))
}
