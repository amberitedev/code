import type { Instance } from '@amberite/contracts/engine'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { CheckShare } from '../../sharing/checkShare.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { ActionFailed, PlayInstance, RemoveInstance } from '../commands.ts'
import { InstanceSettings } from '../openInstanceSettings.ts'
import { instance } from '../testInstance.ts'
import { DeleteInstanceModal, DeleteInstanceModalEvents } from './DeleteInstanceModal.ts'
import { GoHome, InstanceFrameNoDeps, type InstanceTab } from './InstanceFrame.ts'
import { InstanceSettingsModal } from './InstanceSettingsModal.ts'

const frame = (
	tab: InstanceTab,
	steps: (scene: HtmlScene.Steps<typeof InstanceFrameNoDeps>) => void,
) =>
	Effect.map(
		HtmlScene.make(InstanceFrameNoDeps, {
			instanceId: 'Survival',
			tab,
			path: `/instance/Survival/${tab}`,
		}),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.shared(InstanceSettings, { open: false, section: 'general', run: 0 })
					.loaded('processes', [])
					.loaded('launching', [])
					.loaded('accounts', { signedIn: { userId: 'me', token: 'token' }, saved: ['me'] }),
			),
	)

const sharedAs = (role: 'owner' | 'member', fields: Partial<Instance> = {}) =>
	instance('Survival', {
		sharedInstance: {
			id: 'share',
			role,
			managerId: role === 'member' ? 'friend' : null,
			serverManagerName: null,
			serverManagerIconUrl: null,
			linkedUserId: 'me',
			status: 'upToDate',
			appliedVersion: 1,
			latestVersion: 1,
			restoredFromRemote: false,
		},
		...fields,
	})

/** The tab bar, when it has a tab named `label`. */
const link = (label: string) =>
	Locator.make(`the ${label} tab`, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter((node) => {
			const links = node.props?.['links']
			return isTabs(links) && links.some((each) => each.label === label && each.shown !== false)
		})
	})
const isTabs = Schema.is(
	Schema.Array(Schema.Struct({ label: Schema.String, shown: Schema.optional(Schema.Boolean) })),
)
const play = HtmlLocator.role('button', { name: 'Play' })

// A new instance opens before the list has it, so only a listed instance going away is a delete.
it.effect('waits for a new instance to be listed, and goes home once it is deleted', () =>
	frame('content', (scene) =>
		scene
			.keepPending('settings')
			.loaded('instances', [])
			.expectNone()
			.loaded('instances', [instance('Survival')])
			.expectMount(TrackRows({}))
			.loaded('instances', [])
			.expectExact(GoHome)
			.resolve(GoHome, Component.noop),
	),
)

it.effect('the App settings choose the optional tabs', () =>
	frame('content', (scene) =>
		scene
			.loaded('instances', [instance('Survival')])
			.loaded('settings', { ...clientSettings, showWorldsTabInInstances: false })
			.expectMount(TrackRows({}))
			.expect(link('Files'))
			.toExist()
			.expect(link('Screenshots'))
			.toExist()
			.expect(link('Quickplay'))
			.toBeAbsent()
			.loaded('settings', {
				...clientSettings,
				showFilesTabInInstances: false,
				showScreenshotsTabInInstances: false,
			})
			.expect(link('Files'))
			.toBeAbsent()
			.expect(link('Screenshots'))
			.toBeAbsent()
			.expect(link('Quickplay'))
			.toExist(),
	),
)

it.effect('leaves the Share tab once the instance is locked', () =>
	frame('share', (scene) => {
		const leaving = (subscriptions: ReadonlyArray<string>) =>
			subscriptions.some((key) => key.includes('lost-tab'))
		scene
			.keepPending('settings')
			.loaded('instances', [sharedAs('owner')])
			.keepPending('cores')
			.expectMount(TrackRows({}))
			.check(({ subscriptions }) => expect(leaving(subscriptions())).toBe(false))
			.loaded('instances', [sharedAs('owner', { quarantined: true })])
			.check(({ subscriptions }) => expect(leaving(subscriptions())).toBe(true))
	}),
)

it.effect('a refused delete from the settings popup says why, on the page of the instance', () =>
	frame('content', (scene) =>
		scene
			.shared(InstanceSettings, { open: true, section: 'general', run: 0 })
			.keepPending('settings')
			.loaded('instances', [instance('Survival')])
			.expectMount(TrackRows({}))
			.childEmit(InstanceSettingsModal, 'settings:0', { _tag: 'Delete' })
			.childEmit(DeleteInstanceModal, 'delete', DeleteInstanceModalEvents.Confirmed())
			.expectExact(RemoveInstance.make({ instanceId: 'Survival' }))
			.fail(RemoveInstance, new ActionFailed({ reason: 'The game is running.' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'An error occurred',
						text: 'The game is running.',
						type: 'error',
					},
				}),
			)
			.expectNone(),
	),
)

it.effect('a member plays an update the owner pushed once it is in, and not without it', () =>
	frame('content', (scene) =>
		scene
			.keepPending('settings')
			.loaded('instances', [sharedAs('member')])
			.keepPending('cores')
			.expectMount(TrackRows({}))
			.click(play)
			.expectExact(CheckShare.make({ instanceId: 'Survival' }))
			.resolve(CheckShare, true)
			.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: false })
			.expectNone()
			.click(play)
			.resolve(CheckShare, true)
			.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: true })
			.expectExact(PlayInstance.make({ instanceId: 'Survival', quickPlay: { _tag: 'None' } }))
			.resolve(PlayInstance, Component.noop),
	),
)
