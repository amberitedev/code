import OldBasicMarkdownText from '@modrinth/ui/src/components/base/BasicMarkdownText.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { BasicMarkdownText } from './BasicMarkdownText.ts'

const text =
	'Uses **bold _nested_ text**, `code`, a [link](https://modrinth.com/legal) and https://example.com\nOn a new line, <b>not html</b> &amp; ![no image](x.png)'

test('BasicMarkdownText matches the original when its link is hovered', () =>
	twin({
		vue: { component: OldBasicMarkdownText, props: { text } },
		effect: (h) => BasicMarkdownText(h, { text }),
		steps: [{ hover: 'a' }],
	}))

test('BasicMarkdownText with its own link target matches the original', () =>
	twin({
		vue: { component: OldBasicMarkdownText, props: { text: '[Docs](/docs)', target: '_self' } },
		effect: (h) => BasicMarkdownText(h, { text: '[Docs](/docs)', target: '_self' }),
	}))
