import OldButton from '@modrinth/ui/src/components/base/buttons/Button.vue'
import OldEmptyState from '@modrinth/ui/src/components/base/EmptyState.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { Button } from './buttons/Button.ts'
import { EmptyState } from './EmptyState.ts'

test('EmptyState with an illustration, text and actions matches the original', () =>
	twin({
		vue: {
			component: OldEmptyState,
			props: { type: 'no-documents', heading: 'No servers', description: 'Create one to start.' },
			slots: { actions: () => vh(OldButton, { type: 'colored' }, () => 'New server') },
		},
		effect: (h) =>
			EmptyState(h, {
				type: 'no-documents',
				heading: 'No servers',
				description: 'Create one to start.',
				actions: [Button(h, { type: 'colored' }).children('New server')],
			}),
		steps: [{ hover: 'button' }],
	}))

test('EmptyState with only a heading matches the original', () =>
	twin({
		vue: { component: OldEmptyState, props: { heading: 'Nothing here' } },
		effect: (h) => EmptyState(h, { heading: 'Nothing here' }),
	}))
