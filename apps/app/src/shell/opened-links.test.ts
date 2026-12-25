import { UnknownFileWarningModal } from '@amberite/ui/components/modal/UnknownFileWarningModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { StopWarning } from '../content/commands.ts'
import {
	ModpackAlreadyInstalledModal,
	ModpackAlreadyInstalledModalEvents,
} from '../content/components/ModpackAlreadyInstalledModal.ts'
import { InstallModpack } from '../content/install.ts'
import { englishIntl } from '../i18n.ts'
import { InstallShare, JoinShare, JoinShareEvents } from '../sharing/components/JoinShare.ts'
import { ShareFailed } from '../sharing/share-errors.ts'
import { AllowRequest, installPack, OpenedLinksView, PreviewModpackFile } from './opened-links.ts'
import { FindOpenedInstall, InstallModpackFile, type OpenedInstall } from './opened-installs.ts'

const path = 'C:/Downloads/pack.mrpack'
const request = { _tag: 'InstallModpackFile', path } as const

/** The pack opened, let through and read. */
const read = Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
	scene
		.shared(I18n, englishIntl)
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

it.effect("a file Modrinth doesn't know can stop its own warning", () =>
	Effect.map(read, (scene) =>
		scene
			.resolve(PreviewModpackFile, {
				_tag: 'FoundUnknownPack',
				pack: { path, fileName: 'pack.mrpack', externalFiles: [], offerSandbox: false },
			})
			.childEmit(UnknownFileWarningModal, { _tag: 'Continue', dontShowAgain: true })
			.expectExact(installPack(path, false), StopWarning)
			.resolve(InstallModpackFile, Component.noop)
			.resolve(StopWarning, { _tag: 'Ignored' }),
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

/** An install link opened, let through and looked up as `install`. */
const looked = (
	request:
		| { readonly _tag: 'InstallProject'; readonly projectId: string }
		| { readonly _tag: 'InstallVersion'; readonly versionId: string },
	install: OpenedInstall,
) =>
	Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
			.expectExact(AllowRequest.make({ request }))
			.resolve(AllowRequest, { _tag: 'AllowedRequest', request })
			.expectExact(FindOpenedInstall)
			.resolve(FindOpenedInstall, install),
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

it.effect('a modpack link installs at once, and asks when this machine has the pack', () =>
	Effect.map(
		looked(
			{ _tag: 'InstallProject', projectId: 'pack' },
			{ _tag: 'Modpack', ...pack, duplicate: false },
		),
		(scene) =>
			scene
				.expectExact(InstallModpack.make({ ...pack, duplicate: false }))
				.resolve(InstallModpack, {
					_tag: 'AlreadyInstalled',
					...pack,
					instanceId: 'mine',
					name: 'My pack',
				})
				.expectNone()
				.childEmit(
					ModpackAlreadyInstalledModal,
					'duplicate',
					ModpackAlreadyInstalledModalEvents.Duplicate(),
				)
				.expectExact(InstallModpack.make({ ...pack, duplicate: true }))
				.resolve(InstallModpack, { _tag: 'Installed', projectId: 'pack' }),
	),
)

it.effect("a version link offers that version to the instance it's picked for", () =>
	Effect.map(
		looked(
			{ _tag: 'InstallVersion', versionId: 'v2' },
			{
				_tag: 'Project',
				picking: {
					projectId: 'sodium',
					versionId: 'v2',
					title: 'Sodium',
					iconUrl: null,
					projectType: 'mod',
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

it.effect('an invite link asks over the page, and tells the user when its install fails', () => {
	const request = { _tag: 'AcceptInvite', inviteId: 'invite' } as const
	const preview = {
		sharedInstanceId: 'share',
		name: 'Skyblock',
		loader: 'fabric' as const,
		gameVersion: '1.21.1',
		iconUrl: null,
		modCount: 3,
		contentVersionIds: [],
		externalFiles: [],
		managerId: null,
		serverManagerName: null,
		serverManagerIconUrl: null,
		instanceIconUrl: null,
		instanceIconConfig: null,
		inviter: null,
		installed: null,
	}
	return Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
			.expectExact(AllowRequest.make({ request }))
			.resolve(AllowRequest, { _tag: 'AllowedRequest', request })
			.expectNone()
			.childEmit(JoinShare, 'invite-invite', JoinShareEvents.Accepted({ preview, sandbox: true }))
			.expectExact(
				InstallShare.make({ source: { _tag: 'Link', inviteId: 'invite' }, preview, sandbox: true }),
			)
			.keepPending(InstallShare)
			.childEmit(JoinShare, 'invite-invite', JoinShareEvents.Closed({ deleted: false }))
			.fail(InstallShare, new ShareFailed({ kind: 'network', reason: 'No connection' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Network error',
						text: 'Unable to connect to shared instances API',
						type: 'error',
					},
				}),
			),
	)
})
