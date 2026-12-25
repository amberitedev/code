import { CoresUnlisted } from '@amberite/client-runtime/queries/cores'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { CreateServerFromInstanceView } from './CreateServerFromInstance.ts'

it.effect('it says so and closes when the Cores fail to load', () =>
	Effect.map(
		HtmlScene.make(CreateServerFromInstanceView, {
			open: true,
			instanceId: 'local:sky',
			instanceName: 'Sky',
			shared: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loadFailed('cores', new CoresUnlisted())
				.subscription('open:true', { _tag: 'Opened' })
				.sent(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: 'Could not load your Cores',
							text: 'Check your connection, then try again.',
						},
					}),
				)
				.emitted({ _tag: 'Hide' }),
	),
)
