import OldStatItem from '@modrinth/ui/src/components/base/StatItem.vue'
import UsersIcon from '@modrinth/assets/icons/users.svg?component'
import UsersIconView from '@modrinth/assets/icons/users.svg?view'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { StatItem } from './StatItem.ts'

test('a StatItem matches the original', () =>
	twin({
		vue: { component: OldStatItem, slots: { default: () => [vh(UsersIcon), '12 online'] } },
		effect: (h) => StatItem(h).children(UsersIconView(h), '12 online'),
	}))
