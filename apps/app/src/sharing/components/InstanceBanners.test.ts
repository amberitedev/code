import { SharedInstanceUnavailable } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance } from '../../playing/testInstance.ts'
import { Pushes } from '../pushes.ts'
import { InstanceBannersNoDeps } from './InstanceBanners.ts'

const shared = (role: 'owner' | 'member', status: 'stale' | 'upToDate') =>
	instance('Skyblock', {
		sharedInstance: {
			id: 'share',
			role,
			managerId: null,
			serverManagerName: null,
			serverManagerIconUrl: null,
			linkedUserId: 'me',
			status,
			appliedVersion: 1,
			latestVersion: 1,
			restoredFromRemote: false,
		},
	})

const scene = (
	props: { readonly instance: ReturnType<typeof instance>; readonly signedInAs: string },
	steps: (scene: HtmlScene.Steps<typeof InstanceBannersNoDeps>) => void,
) =>
	Effect.map(HtmlScene.make(InstanceBannersNoDeps, { instance: props.instance }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.shared(Pushes, { ongoing: [], uploads: [] })
				.loaded('cores', [])
				.loaded('accounts', {
					signedIn: { userId: props.signedInAs, token: 'token' },
					saved: [props.signedInAs],
				}),
		),
	)

const pushes = Locator.text("Your changes haven't been shared yet")

it.effect('an owner sees what waits to be pushed', () =>
	scene({ instance: shared('owner', 'stale'), signedInAs: 'me' }, (s) =>
		s.loaded('preview', null).expect(pushes).toExist(),
	),
)

it.effect("another account sees whose share it is instead of what it can't push", () =>
	scene({ instance: shared('owner', 'stale'), signedInAs: 'other' }, (s) =>
		s
			.loaded('users', [])
			.expect(pushes)
			.toBeAbsent()
			.expect(Locator.text('You are using the wrong Amberite account'))
			.toExist(),
	),
)

it.effect('still says access was revoked once losing it has unlinked the instance', () =>
	scene({ instance: shared('member', 'upToDate'), signedInAs: 'me' }, (s) => {
		const revoked = Locator.text('Shared instance no longer available')
		s.loadFailed(
			'preview',
			new SharedInstanceUnavailable({ reason: 'accessRevoked', message: 'Access revoked' }),
		)
			.expect(revoked)
			.toExist()
			.props({ instance: instance('Skyblock') })
			.expect(revoked)
			.toExist()
	}),
)

it.effect('says nothing is lost to an owner who just ended their share', () =>
	scene({ instance: shared('owner', 'upToDate'), signedInAs: 'me' }, (s) =>
		s
			.props({ instance: instance('Skyblock') })
			.loadFailed('preview', new SharedInstanceUnavailable({ reason: 'deleted', message: 'Gone' }))
			.expect(Locator.text('Shared instance unavailable'))
			.toBeAbsent(),
	),
)
