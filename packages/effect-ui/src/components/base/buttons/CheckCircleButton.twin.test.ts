import OldButtonLink from '@modrinth/ui/src/components/base/buttons/ButtonLink.vue'
import OldCheckCircleButton from '@modrinth/ui/src/components/base/buttons/CheckCircleButton.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../../testing/twin.ts'
import { ButtonLink } from './ButtonLink.ts'
import { CheckCircleButton } from './CheckCircleButton.ts'

for (const checked of [true, false]) {
	test(`a ${checked ? 'checked' : 'unchecked'} CheckCircleButton matches the original`, () =>
		twin({
			vue: { component: OldCheckCircleButton, props: { checked }, slots: { default: 'Vanilla' } },
			effect: (h) => CheckCircleButton(h, { checked, children: ['Vanilla'] }),
			steps: [{ hover: 'button' }],
		}))
}

test('a ButtonLink to a web page matches the original', () =>
	twin({
		vue: {
			component: OldButtonLink,
			props: { href: 'https://modrinth.com', target: '_blank', type: 'colored', color: 'brand' },
			slots: { default: 'Open' },
		},
		effect: (h) =>
			ButtonLink(h, {
				href: 'https://modrinth.com',
				target: '_blank',
				type: 'colored',
				color: 'brand',
			}).children('Open'),
		steps: [{ hover: 'a' }],
	}))

test('a disabled ButtonLink matches the original', () =>
	twin({
		vue: {
			component: OldButtonLink,
			props: { href: 'https://modrinth.com', disabled: true, size: 'sm', download: true },
			slots: { default: 'Download' },
		},
		effect: (h) =>
			ButtonLink(h, {
				href: 'https://modrinth.com',
				disabled: true,
				size: 'sm',
				download: true,
			}).children('Download'),
	}))
