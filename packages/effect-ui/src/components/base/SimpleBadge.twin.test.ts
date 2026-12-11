import OldSimpleBadge from '@modrinth/ui/src/components/base/SimpleBadge.vue'
import UsersIcon from '@modrinth/assets/icons/users.svg?component'
import UsersIconView from '@modrinth/assets/icons/users.svg?view'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { SimpleBadge } from './SimpleBadge.ts'

test('a SimpleBadge with an icon matches the original', () =>
	twin({
		vue: { component: OldSimpleBadge, props: { icon: UsersIcon, formattedName: 'Multiplayer' } },
		effect: (h) => SimpleBadge(h, { icon: UsersIconView, formattedName: 'Multiplayer' }),
	}))

test('a SimpleBadge with only a name matches the original', () =>
	twin({
		vue: { component: OldSimpleBadge, props: { formattedName: 'Singleplayer' } },
		effect: (h) => SimpleBadge(h, { formattedName: 'Singleplayer' }),
	}))
