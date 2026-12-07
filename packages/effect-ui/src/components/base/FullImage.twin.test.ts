import OldFullImage from '@modrinth/ui/src/components/base/FullImage.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { FullImage } from './FullImage.ts'

const src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='

test('FullImage matches the original', () =>
	twin({
		vue: {
			component: OldFullImage,
			props: { src, rawSrc: `${src}#raw`, alt: 'Screenshot', class: 'h-10 w-10' },
		},
		effect: (h) =>
			FullImage(h, { src, rawSrc: `${src}#raw` })
				.attr('alt', 'Screenshot')
				.class('h-10 w-10'),
	}))
