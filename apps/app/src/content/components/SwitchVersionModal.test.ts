import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { FileBusy } from '@amberite/contracts/engine'
import { ProjectNotFound, type Version } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Command } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { expect, it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import {
	SwitchVersion,
	SwitchVersionModal,
	SwitchVersionModalEvents,
} from './SwitchVersionModal.ts'

const version = (id: string, versionNumber: string): Version => ({
	id,
	projectId: 'sodium',
	authorId: 'a',
	name: versionNumber,
	versionNumber,
	versionType: 'release',
	status: 'listed',
	featured: false,
	datePublished: DateTime.makeUnsafe(0),
	downloads: 0,
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	dependencies: [],
	files: [],
})

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }
const props = { ...at, locked: false }
const sodium = {
	path: 'mods/sodium-2.jar',
	projectId: 'sodium',
	versionId: 'v2',
	title: 'Sodium',
	iconUrl: null,
	projectType: 'mod',
	gameVersion: '1.21.1',
	loader: 'fabric',
}

it.effect('switching a mod closes at the click, and the switch ends after the modal is gone', () =>
	Effect.map(HtmlScene.make(SwitchVersionModal, { ...props, target: sodium }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('versions', { id: 'sodium' }, [version('v2', '2.0.0'), version('v1', '1.0.0')])
			.expectMount(FocusInputOnClick({}))
			.click(Locator.and(HtmlLocator.role('option'), Locator.attr('aria-selected', 'false')))
			.click(HtmlLocator.role('button', { name: 'Switch to 1.0.0' }))
			.expectExact(
				SwitchVersion.make({
					...at,
					projectPath: 'mods/sodium-2.jar',
					versionId: 'v1',
					title: 'Sodium',
				}),
			)
			.emitted(
				SwitchVersionModalEvents.Installing({ paths: ['mods/sodium-2.jar'] }),
				SwitchVersionModalEvents.Closed(),
			)
			.props((current) => ({ ...current, target: null }))
			.resolve(SwitchVersion, { _tag: 'Switched' })
			.emitted(SwitchVersionModalEvents.Settled({ paths: ['mods/sodium-2.jar'] })),
	),
)

it.effect('a file the game on this computer holds asks to close Minecraft', () =>
	Effect.gen(function* () {
		const change = yield* SwitchVersion
		const file = { projectPath: 'mods/sodium-2.jar', versionId: 'v1', title: 'Sodium' }
		expect(yield* change({ ...at, ...file })).toEqual({
			_tag: 'Failed',
			reason: 'Close Minecraft to change Sodium.',
		})
	}).pipe(
		Effect.provide(
			SwitchVersion.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						Layer.mock(Cores)({}),
						Layer.mock(Engine)({
							SwitchProjectVersion: (({ projectPath }: { readonly projectPath: string }) =>
								Effect.fail(
									new FileBusy({ path: projectPath, cause: 'held' }),
								)) as Engine['Service']['SwitchProjectVersion'],
						}),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	),
)

it.effect('versions that fail to load say so, and the list has none', () =>
	Effect.map(HtmlScene.make(SwitchVersionModal, { ...props, target: sodium }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loadFailed('versions', { id: 'sodium' }, new ProjectNotFound())
			.expectMount(FocusInputOnClick({}))
			.subscription('failed-load:"sodium"', {
				_tag: 'FailedLoad',
				reason: 'Modrinth has no such project.',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Failed to load versions',
						text: 'Modrinth has no such project.',
						type: 'error',
					},
				}),
			)
			.expect(Locator.text('No versions found')),
	),
)

it.effect('a modpack opens on its update, ready to switch to', () =>
	Effect.map(
		HtmlScene.make(SwitchVersionModal, {
			...props,
			target: {
				path: null,
				projectId: 'pack',
				versionId: 'v1',
				initialVersionId: 'v2',
				title: 'Pack',
				iconUrl: null,
				projectType: 'modpack',
				gameVersion: '1.21.1',
				loader: 'fabric',
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('versions', { id: 'pack' }, [version('v2', '2.0.0'), version('v1', '1.0.0')])
				.expectMount(FocusInputOnClick({}))
				.click(HtmlLocator.role('button', { name: 'Update to 2.0.0' }))
				.emitted(SwitchVersionModalEvents.PickedPack({ versionId: 'v2', ask: null })),
	),
)
