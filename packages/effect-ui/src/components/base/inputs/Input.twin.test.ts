import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import OldInput from '@modrinth/ui/src/components/base/inputs/Input.vue'
import OldSearchIcon from '@modrinth/assets/icons/search.svg?component'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../testing/twin.ts'
import { Input } from './Input.ts'
import { Textarea } from './Textarea.ts'
import OldTextarea from '@modrinth/ui/src/components/base/inputs/Textarea.vue'

test('a search Input with an icon, typed into, matches the original', () =>
	twin({
		vue: {
			component: OldInput,
			props: { placeholder: 'Search', icon: OldSearchIcon, class: 'w-full' },
		},
		effect: (h) => Input(h, { placeholder: 'Search', icon: SearchIcon }).class('w-full'),
		steps: [{ hover: 'input' }, { click: 'input' }],
	}))

test('a clearable Input with a value matches the original', () =>
	twin({
		vue: { component: OldInput, props: { modelValue: 'hello', clearable: true, size: 'small' } },
		effect: (h) => Input(h, { value: 'hello', clearable: true, size: 'small' }),
		steps: [{ hover: 'button' }],
	}))

test('a number Input with prefix and suffix matches the original', () =>
	twin({
		vue: {
			component: OldInput,
			props: { modelValue: 4096, type: 'number', min: 0, max: 8192, step: 512, id: 'ram' },
			slots: { prefix: 'RAM', suffix: 'MB' },
		},
		effect: (h) =>
			Input(h, {
				value: 4096,
				type: 'number',
				min: 0,
				max: 8192,
				step: 512,
				id: 'ram',
				prefix: ['RAM'],
				suffix: ['MB'],
			}),
	}))

test('a disabled invalid Input with trailing content matches the original', () =>
	twin({
		vue: {
			component: OldInput,
			props: { disabled: true, error: true, readonly: true, wrapperClass: 'grow', name: 'n' },
			slots: { trailing: () => vh('span', 'kb') },
		},
		effect: (h) =>
			Input(h, {
				disabled: true,
				error: true,
				readonly: true,
				wrapperClass: 'grow',
				name: 'n',
				trailing: [h.span.children('kb')],
			}),
	}))

test('a Textarea matches the original', () =>
	twin({
		vue: {
			component: OldTextarea,
			props: { modelValue: 'notes', rows: 5, resize: 'vertical', placeholder: 'Write' },
		},
		effect: (h) =>
			Textarea(h, { value: 'notes', rows: 5, resize: 'vertical', placeholder: 'Write' }),
		steps: [{ click: 'textarea' }],
	}))

test('an invalid Textarea with leading content matches the original', () =>
	twin({
		vue: {
			component: OldTextarea,
			props: { error: true, appearance: 'transparent' },
			slots: { leading: () => vh('span', 'i') },
		},
		effect: (h) =>
			Textarea(h, { error: true, appearance: 'transparent', leading: [h.span.children('i')] }),
	}))
