import { ProjectNotFound } from '@amberite/contracts/modrinth'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { InstallToPlayModalNoDeps } from './InstallToPlayModal.ts'

it.effect("a server whose modpack can't be downloaded offers no install", () =>
	Effect.map(
		HtmlScene.make(InstallToPlayModalNoDeps, {
			install: {
				projectId: 'smp',
				name: 'Friendly SMP',
				iconUrl: null,
				address: 'play.example.net',
				content: { kind: 'modpack', projectId: 'pack', versionId: 'v1' },
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loadFailed('pack', new ProjectNotFound())
				.keepPending('version')
				.expect(HtmlLocator.role('link', { name: 'Report' }))
				.toExist()
				.expect(HtmlLocator.role('button', { name: 'Install' }))
				.toBeAbsent(),
	),
)
