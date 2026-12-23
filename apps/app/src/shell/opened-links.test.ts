import { UnknownFileWarningModal } from '@amberite/ui/components/modal/UnknownFileWarningModal'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component, Router } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { InstallModpack } from '../content/install.ts'
import { AllowRequest, installPack, OpenedLinksView, PreviewModpackFile } from './opened-links.ts'
import { InstallLinkModal, InstallLinkModalEvents } from './InstallLinkModal.ts'
import { FindOpenedInstall, InstallModpackFile, type OpenedInstall } from './opened-installs.ts'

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
			.resolve(PreviewModpackFile, { _tag: 'InstallPack', path, sandbox: false })
			.expectExact(InstallModpackFile)
			.resolve(InstallModpackFile, Component.noop),
	),
)

it.effect('an unknown pack installs only once the user confirms the warning', () =>
	Effect.map(read, (scene) =>
		scene
			.resolve(PreviewModpackFile, {
				_tag: 'FoundUnknownPack',
				pack: {
					path,
					fileName: 'pack.mrpack',
					externalFiles: ['mods/elsewhere.jar'],
					offerSandbox: false,
				},
			})
			.expectNone()
			.childEmit(UnknownFileWarningModal, { _tag: 'Continue', dontShowAgain: false })
			.expectExact(installPack(path, false))
			.resolve(InstallModpackFile, Component.noop),
	),
)

it.effect('an unknown pack installs with the sandbox on when the user picks it', () =>
	Effect.map(read, (scene) =>
		scene
			.resolve(PreviewModpackFile, {
				_tag: 'FoundUnknownPack',
				pack: { path, fileName: 'pack.mrpack', externalFiles: [], offerSandbox: true },
			})
			.childEmit(UnknownFileWarningModal, { _tag: 'Sandbox' })
			.expectExact(installPack(path, true))
			.resolve(InstallModpackFile, Component.noop),
	),
)

/** An install link opened and let through, looked up as `install`, and its project's page shown. */
const offered = (
	request:
		| { readonly _tag: 'InstallProject'; readonly projectId: string }
		| { readonly _tag: 'InstallVersion'; readonly versionId: string },
	install: OpenedInstall,
) =>
	Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
		scene
			.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
			.expectExact(AllowRequest.make({ request }))
			.resolve(AllowRequest, { _tag: 'AllowedRequest', request })
			.expectExact(FindOpenedInstall)
			.resolve(FindOpenedInstall, install)
			.expectExact(Router.Push)
			.resolve(Router.Push, 'navigated'),
	)

/** The props of the child at `key` in a rendered view. */
const childProps = (node: unknown, key: string): unknown => {
	if (typeof node !== 'object' || node === null) return undefined
	if ('_tag' in node && node._tag === 'Child' && 'key' in node && node.key === key)
		return 'props' in node ? node.props : undefined
	const children = 'children' in node && Array.isArray(node.children) ? node.children : []
	for (const child of children) {
		const props = childProps(child, key)
		if (props !== undefined) return props
	}
	return undefined
}

const pack = { projectId: 'pack', versionId: 'v1', title: 'Pack', iconUrl: null }

it.effect('a modpack link installs only once the user confirms', () =>
	Effect.map(
		offered({ _tag: 'InstallProject', projectId: 'pack' }, { _tag: 'Modpack', ...pack }),
		(scene) =>
			scene
				.expectNone()
				.childEmit(InstallLinkModal, 'install-modpack', InstallLinkModalEvents.Install())
				.expectExact(InstallModpack.make({ ...pack, duplicate: false }))
				.resolve(InstallModpack, { _tag: 'Installed', projectId: 'pack' }),
	),
)

it.effect("a version link offers that version to the instance it's picked for", () =>
	Effect.map(
		offered(
			{ _tag: 'InstallVersion', versionId: 'v2' },
			{
				_tag: 'Project',
				picking: {
					projectId: 'sodium',
					versionId: 'v2',
					title: 'Sodium',
					iconUrl: null,
					projectType: 'mod',
					targets: [{ game_version: '1.21.1', loader: 'fabric' }],
				},
			},
		),
		(scene) =>
			scene.check((current) =>
				expect(childProps(current.view(), 'install-project')).toMatchObject({
					picking: { versionId: 'v2' },
				}),
			),
	),
)
