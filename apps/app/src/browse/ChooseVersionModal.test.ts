import type { Version } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { expect, it } from '@effect/vitest'

import { englishIntl } from '../i18n.ts'
import { ChooseVersionModal, ChooseVersionModalEvents, newestFor } from './ChooseVersionModal.ts'

const version = (
	id: string,
	day: number,
	loader: string,
	versionType: Version['versionType'] = 'release',
): Version => ({
	id,
	projectId: 'sodium',
	authorId: 'a',
	name: id,
	versionNumber: id,
	versionType,
	status: 'listed',
	featured: false,
	datePublished: DateTime.makeUnsafe(day * 86_400_000),
	downloads: 0,
	loaders: [loader],
	gameVersions: ['1.21.1'],
	dependencies: [],
	files: [],
})

const target = { gameVersion: '1.21.1', loader: 'fabric', channel: 'release' as const }
const choosing = {
	projectId: 'sodium',
	title: 'Sodium',
	iconUrl: null,
	projectType: 'mod',
	filters: null,
}
const versions = [version('forge-3', 3, 'forge'), version('fabric-2', 2, 'fabric')]

it.effect('it starts on the newest version that fits, and hides those that do not', () =>
	Effect.map(HtmlScene.make(ChooseVersionModal, { open: true, target, choosing }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('versions', versions)
			.expectMount(FocusInputOnClick({}))
			.expect(HtmlLocator.role('option', { name: 'forge-3' }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Install fabric-2' }))
			.emitted(ChooseVersionModalEvents.Chose({ versionId: 'fabric-2', compatible: true })),
	),
)

it.effect(
	'filters the instance cannot run start on their own newest version, to install anyway',
	() =>
		Effect.map(
			HtmlScene.make(ChooseVersionModal, {
				open: true,
				target,
				choosing: { ...choosing, filters: { gameVersions: [], loaders: ['forge'] } },
			}),
			(scene) =>
				scene
					.shared(I18n, englishIntl)
					.loaded('versions', versions)
					.keepPending('tags')
					.expectMount(FocusInputOnClick({}))
					.click(HtmlLocator.role('button', { name: 'Install anyway' }))
					.emitted(ChooseVersionModalEvents.Chose({ versionId: 'forge-3', compatible: false })),
		),
)

it('a release instance takes an older release over a newer beta, and a beta when it is all there is', () => {
	const beta = version('beta', 3, 'fabric', 'beta')
	const release = version('release', 2, 'fabric')
	expect(newestFor([beta, release], 'release')).toBe(release)
	expect(newestFor([beta, release], 'beta')).toBe(beta)
	expect(newestFor([beta], 'release')).toBe(beta)
})
