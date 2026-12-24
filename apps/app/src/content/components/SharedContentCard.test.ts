import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { SharedContentCard } from './SharedContentCard.ts'

const update = HtmlLocator.role('button', { name: 'Update available' })
const preview = (updateAvailable: boolean) => ({
	sharedInstanceId: 'share',
	currentVersion: 1,
	latestVersion: updateAvailable ? 2 : 1,
	updateAvailable,
	diffs: [],
})

const bob = {
	id: 'bob',
	username: 'Bob',
	displayName: null,
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T00:00:00Z',
	role: 'developer',
	email: null,
	emailVerified: null,
	hasPassword: null,
	hasTotp: null,
	allowFriendRequests: null,
} as const

it.effect('names who shares the content, and offers their update until it is installed', () =>
	Effect.map(
		HtmlScene.make(SharedContentCard, {
			instanceId: 'survival',
			name: 'Survival',
			iconPath: null,
			share: {
				id: 'share',
				role: 'member',
				managerId: 'bob',
				serverManagerName: null,
				serverManagerIconUrl: null,
				linkedUserId: 'alice',
				status: 'upToDate',
				appliedVersion: 1,
				latestVersion: 1,
				restoredFromRemote: false,
			},
			updating: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [])
				.loaded('owner', [bob])
				.loaded('preview', preview(false))
				.expect(Locator.text('Bob'))
				.toExist()
				.expect(update)
				.toBeAbsent()
				.loaded('preview', preview(true))
				.click(update)
				.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: true })
				.loaded('preview', preview(false))
				.expect(update)
				.toBeAbsent(),
	),
)
