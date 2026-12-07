import OldInlineEditableText from '@modrinth/ui/src/components/base/InlineEditableText.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { InlineEditableText } from './InlineEditableText.ts'

// Typing is left out: each side's click takes focus from the other, which ends its edit.
test('InlineEditableText matches the original, then edits on a click', () =>
	twin({
		vue: {
			component: OldInlineEditableText,
			props: { modelValue: 'Survival', placeholder: 'Name', maxLength: 32, class: 'text-base' },
		},
		effect: (h) =>
			InlineEditableText(h, {
				props: { value: 'Survival', placeholder: 'Name', maxLength: 32, class: 'text-base' },
			}),
		steps: [{ hover: 'button' }, { click: 'button' }],
	}))

test('InlineEditableText with an edit icon matches the original when hovered', () =>
	twin({
		vue: {
			component: OldInlineEditableText,
			props: { modelValue: 'Screenshots', activationMode: 'icon', iconTextClass: 'select-none' },
		},
		effect: (h) =>
			InlineEditableText(h, {
				props: { value: 'Screenshots', activationMode: 'icon', iconTextClass: 'select-none' },
			}),
		steps: [{ hover: 'div > div' }],
	}))

test('InlineEditableText in manual mode matches the original', () =>
	twin({
		vue: {
			component: OldInlineEditableText,
			props: {
				modelValue: '',
				defaultValue: 'Untitled',
				activationMode: 'manual',
				maxWidth: '24rem',
				class: '!h-10 text-base font-semibold',
			},
		},
		effect: (h) =>
			InlineEditableText(h, {
				props: {
					value: '',
					defaultValue: 'Untitled',
					activationMode: 'manual',
					maxWidth: '24rem',
					class: '!h-10 text-base font-semibold',
				},
			}),
	}))
