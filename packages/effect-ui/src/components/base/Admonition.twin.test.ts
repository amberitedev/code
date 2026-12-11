import OldAdmonition from '@modrinth/ui/src/components/base/Admonition.vue'
import OldUnknownFileSandboxNotice from '@modrinth/ui/src/components/modal/UnknownFileSandboxNotice.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { makeVIntl } from '../../composables/i18n.ts'
import { twin } from '../../testing/twin.ts'
import { UnknownFileSandboxNotice } from '../modal/UnknownFileSandboxNotice.ts'
import { Admonition, type AdmonitionType } from './Admonition.ts'

const BACKUP_TIME = Date.parse('2026-01-01T00:00:00Z')

const types: ReadonlyArray<AdmonitionType> = [
	'info',
	'warning',
	'critical',
	'success',
	'neutral',
	'circle-warning',
]

for (const type of types) {
	test(`a dismissible ${type} Admonition matches the original`, () =>
		twin({
			vue: {
				component: OldAdmonition,
				props: { type, header: 'Heads up', body: 'Something happened.', dismissible: true },
			},
			effect: (h) =>
				Admonition(h, { type, header: 'Heads up', body: 'Something happened.', dismissible: true }),
			steps: [{ hover: 'button' }],
		}))
}

test('an Admonition with inline actions and progress matches the original', () =>
	twin({
		vue: {
			component: OldAdmonition,
			props: { type: 'info', header: 'Installing', inlineActions: true, progress: 0.4 },
			slots: { default: 'Body text', actions: () => vh('button', 'Cancel') },
		},
		effect: (h) =>
			Admonition(h, {
				type: 'info',
				header: 'Installing',
				inlineActions: true,
				progress: 0.4,
				children: ['Body text'],
				actions: [h.button.children('Cancel')],
			}),
	}))

// The waiting bar's infinite animation runs out of phase between the two mounts, so it is not twinned.
test('an Admonition with actions underneath and a centered icon matches the original', () =>
	twin({
		vue: {
			component: OldAdmonition,
			props: {
				type: 'warning',
				body: 'Waiting',
				progress: 0,
				progressColor: 'green',
				centerContent: true,
				showActionsUnderneath: true,
			},
			slots: { actions: () => vh('button', 'Retry') },
		},
		effect: (h) =>
			Admonition(h, {
				type: 'warning',
				body: 'Waiting',
				progress: 0,
				progressColor: 'green',
				centerContent: true,
				showActionsUnderneath: true,
				actions: [h.button.children('Retry')],
			}),
	}))

test('an Admonition with a timestamp matches the original', () =>
	twin({
		vue: {
			component: OldAdmonition,
			props: { type: 'neutral', header: 'Backup', timestamp: BACKUP_TIME },
		},
		effect: (h) => Admonition(h, { type: 'neutral', header: 'Backup', timestamp: BACKUP_TIME }),
	}))

test('UnknownFileSandboxNotice matches the original', () =>
	twin({
		vue: { component: OldUnknownFileSandboxNotice },
		effect: (h) => UnknownFileSandboxNotice(h, { intl: makeVIntl('en-US', {}) }),
	}))
