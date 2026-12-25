import { it } from '@effect/vitest'
import { FALLBACK_LOCALE, makeVIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Story } from 'effect/ui/testing'

import {
	ClosedNewInstance,
	ConfirmedUnknownPack,
	CreateNewInstance,
	MakeInstance,
	type NewInstanceRequest,
	OpenedNewInstance,
	OpenInstance,
	ProvideNewInstance,
} from './new-instance.ts'

const request: NewInstanceRequest = {
	_tag: 'Custom',
	name: 'Fabric 1.21.1',
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: 'stable',
	icon: null,
	project: {
		projectId: 'sodium',
		versionId: 'v1',
		title: 'Sodium',
		iconUrl: null,
		projectType: 'mod',
		loaders: ['fabric'],
		gameVersions: ['1.21.1'],
	},
}

// The dialog is keyed by its opening, so opening it again replaces it. The create belongs to the
// shell, and still finishes, and opens the instance, after that.
it.effect('reopening the dialog does not interrupt a create that is waiting', () =>
	Effect.map(Story.make(ProvideNewInstance, {}), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.send(CreateNewInstance({ request }))
			.expectExact(MakeInstance.make({ request }))
			.keepPending(MakeInstance.make({ request }))
			.send(ClosedNewInstance())
			.send(OpenedNewInstance({ tab: 'setup-type' }))
			.resolve(MakeInstance.make({ request }), { _tag: 'Opened', instanceId: 'local:new' })
			.expectExact(OpenInstance.make({ instanceId: 'local:new' }))
			.resolve(OpenInstance.make({ instanceId: 'local:new' }), Component.noop),
	),
)

it.effect('an .mrpack Modrinth does not know is only made once the user confirms it', () => {
	const file = (confirmed: { sandbox: boolean; dontShowAgain: boolean } | null) =>
		MakeInstance.make({ request: { _tag: 'ModpackFile', path: 'C:/packs/odd.mrpack', confirmed } })
	const pack = {
		path: 'C:/packs/odd.mrpack',
		fileName: 'odd.mrpack',
		externalFiles: ['mods/odd.jar'],
		offerSandbox: false,
	}
	return Effect.map(Story.make(ProvideNewInstance, {}), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.send(
				CreateNewInstance({ request: { _tag: 'ModpackFile', path: pack.path, confirmed: null } }),
			)
			.resolve(file(null), { _tag: 'Unknown', pack })
			.send(ConfirmedUnknownPack({ sandbox: false, dontShowAgain: true }))
			.expectExact(file({ sandbox: false, dontShowAgain: true }))
			.resolve(file({ sandbox: false, dontShowAgain: true }), {
				_tag: 'Opened',
				instanceId: 'local:new',
			})
			.resolve(OpenInstance.make({ instanceId: 'local:new' }), Component.noop),
	)
})
