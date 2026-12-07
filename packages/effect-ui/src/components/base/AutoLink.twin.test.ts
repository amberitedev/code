import OldAutoLink from '@modrinth/ui/src/components/base/AutoLink.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { AutoLink } from './AutoLink.ts'

test('an AutoLink to a web URL matches the original when hovered', () =>
	twin({
		vue: {
			component: OldAutoLink,
			props: { to: 'https://modrinth.com/legal/rules', class: 'text-link hover:underline' },
			slots: { default: 'Rules' },
		},
		effect: (h) =>
			AutoLink(h, { to: 'https://modrinth.com/legal/rules' })
				.class('text-link hover:underline')
				.children('Rules'),
		steps: [{ hover: 'a' }],
	}))

test('an AutoLink to nothing matches the original', () =>
	twin({
		vue: {
			component: OldAutoLink,
			props: { to: undefined, class: 'font-medium' },
			slots: { default: 'Someone' },
		},
		effect: (h) => AutoLink(h, {}).class('font-medium').children('Someone'),
	}))
