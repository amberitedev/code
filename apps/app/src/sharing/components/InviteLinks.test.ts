import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { InviteLinksNoDeps } from './InviteLinks.ts'
import { ShareAction } from './ShareAction.ts'

it.effect('revokes an invite link once the owner confirms', () =>
	Effect.map(HtmlScene.make(InviteLinksNoDeps, { instanceId: 'mine' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('links', [
				{ id: 'abc', uses: 1, maxUses: 10, expiration: DateTime.makeUnsafe(86_400_000) },
			])
			.click(HtmlLocator.role('button', { name: 'Revoke link abc' }))
			.click(HtmlLocator.role('button', { name: 'Revoke invite' }))
			.expectExact(
				ShareAction.make({ instanceId: 'mine', change: { _tag: 'RevokeLink', inviteId: 'abc' } }),
			)
			.resolve(ShareAction, Component.noop)
			.emitted({ _tag: 'Revoked', inviteId: 'abc' }),
	),
)
