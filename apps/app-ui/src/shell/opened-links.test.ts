import { UnknownFileWarningModal } from '@amberite/effect-ui/components/modal/UnknownFileWarningModal'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { AllowRequest, OpenedLinksView, PreviewModpackFile } from './opened-links.ts'
import { InstallModpackFile } from './opened-installs.ts'

const path = 'C:/Downloads/pack.mrpack'
const request = { _tag: 'InstallModpackFile', path } as const

/** The pack opened, let through and read. */
const read = Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
	scene
		.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
		.expectExact(AllowRequest.make({ request }))
		.resolve(AllowRequest, { _tag: 'AllowedRequest', request })
		.expectExact(PreviewModpackFile.make({ path })),
)

it.effect('a pack Modrinth knows installs at once', () =>
	Effect.map(read, (scene) =>
		scene
			.resolve(PreviewModpackFile, { _tag: 'InstallPack', path })
			.expectExact(InstallModpackFile)
			.resolve(InstallModpackFile, Component.noop),
	),
)

it.effect('an unknown pack installs only once the user confirms the warning', () =>
	Effect.map(read, (scene) =>
		scene
			.resolve(PreviewModpackFile, {
				_tag: 'FoundUnknownPack',
				pack: { path, fileName: 'pack.mrpack', externalFiles: ['mods/elsewhere.jar'] },
			})
			.expectNone()
			.childEmit(UnknownFileWarningModal, { _tag: 'Continue', dontShowAgain: false })
			.expectExact(InstallModpackFile)
			.resolve(InstallModpackFile, Component.noop),
	),
)
