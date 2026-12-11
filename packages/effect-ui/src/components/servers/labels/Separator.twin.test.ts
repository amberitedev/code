import OldSeparator from '@modrinth/ui/src/components/servers/labels/Separator.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../../testing/twin.ts'
import { Separator } from './Separator.ts'

test('a Separator matches the original', () =>
	twin({ vue: { component: OldSeparator }, effect: (h) => Separator(h) }))

// ServerPlayerCount has no twin: the dev build twins compile keeps the template's comment and the
// space after it, which the production build the App ran drops. The port copies production.
