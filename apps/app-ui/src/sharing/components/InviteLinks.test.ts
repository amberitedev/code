import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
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
			.click(HtmlLocator.role('button', { name: 'Revoke link' }))
			.childEmit(ConfirmModal, 'revoke', { _tag: 'Proceed' })
			.expectExact(
				ShareAction.make({ instanceId: 'mine', change: { _tag: 'RevokeLink', inviteId: 'abc' } }),
			)
			.resolve(ShareAction, { _tag: 'Acted' }),
	),
)
