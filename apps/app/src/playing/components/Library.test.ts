import { JoinSource } from '@amberite/client-runtime/queries/sharing'
import type { ListedCore } from '@amberite/contracts/backend'
import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID, MinecraftAccountRequired } from '@amberite/contracts/playing'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal, ConfirmModalEvents } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import * as Equal from 'effect/Equal'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { SortableList, SortableListEvents } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import {
	CreateInstanceGroup,
	GiveUpShare,
	PlayInstance,
	SetInstanceGroupOrder,
} from '../commands.ts'
import { defaultLibraryDisplay } from '../library.ts'
import { instance, onCore, share } from '../testInstance.ts'
import { LibraryEvents, LibraryNoDeps, LoadLibraryDisplay, SaveLibraryDisplay } from './Library.ts'

const home: ListedCore = {
	id: 'home',
	name: 'Home',
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-01T00:00:00Z',
}

/** Instances on screen: the search field focuses its input on click. */
const listed = (s: HtmlScene.Steps<typeof LibraryNoDeps>, instances: ReadonlyArray<Instance>) =>
	s.loaded('instances', instances)

/** A child component whose props match. A Scene draws one as a node of its props. */
const child = (
	description: string,
	matches: (props: Readonly<Record<string, unknown>>) => boolean,
) =>
	Locator.make(description, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter(
			(node) => node.tag === undefined && node.props !== undefined && matches(node.props),
		)
	})

const openModal = (description: string, title?: string) =>
	child(
		description,
		(props) => props['open'] === true && (title === undefined || props['title'] === title),
	)

const minecraftPrompt = openModal('the open Minecraft account prompt')

const card = (name: string) => HtmlLocator.role('link', { name: `Open ${name}` })

const scene = (
	steps: (scene: HtmlScene.Steps<typeof LibraryNoDeps>) => void,
	display = defaultLibraryDisplay,
) =>
	Effect.map(HtmlScene.make(LibraryNoDeps, {}), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.resolve(LoadLibraryDisplay, display)
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('hidden', ['Hidden'])
				.keepPending('settings')
				.loaded('cores', [home])
				.loaded('servers', { coreId: 'home' }, [])
				.loaded('reachable', { coreId: 'home' }, 'online')
				.loaded('shares', [])
				.loaded('groups', { groups: [], memberships: {} })
				.expectMount(FocusInputOnClick({})),
		),
	)

it.effect('welcomes a user with no instances and asks to create one', () =>
	scene((s) =>
		s
			.loaded('instances', [])
			.expect(HtmlLocator.role('heading', { name: 'Welcome to Amberite' }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Create an instance' }))
			.emitted(LibraryEvents.RequestedNewInstance()),
	),
)

it.effect('moves a group of the user', () =>
	scene(
		(s) =>
			listed(s, [instance('Survival')])
				.loaded('groups', {
					groups: [
						{ id: FAVORITES_GROUP_ID, name: 'Favorites' },
						{ id: 'building', name: 'Building' },
						{ id: 'farming', name: 'Farming' },
					],
					memberships: {},
				})
				.expect(HtmlLocator.role('button', { name: 'Move Farming' }))
				.toExist()
				.childEmit(SortableList, SortableListEvents.Reordered({ from: 1, to: 0 }))
				.expectExact(SetInstanceGroupOrder)
				.resolve(SetInstanceGroupOrder, Component.noop),
		{ ...defaultLibraryDisplay, groupBy: 'group' },
	),
)

it.effect('shows the visible instances that match the search', () =>
	scene((s) =>
		listed(s, [instance('Survival'), instance('Creative'), instance('Hidden')])
			.expect(card('Survival'))
			.toExist()
			.expect(card('Hidden'))
			.toBeAbsent()
			.type(HtmlLocator.role('textbox'), 'surv')
			.expect(card('Survival'))
			.toExist()
			.expect(card('Creative'))
			.toBeAbsent()
			.type(HtmlLocator.role('textbox'), 'nothing')
			.expect(Locator.text('No instances match your search.'))
			.toExist(),
	),
)

it.effect('plays an instance from its card, and asks for a Minecraft account without one', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.expect(minecraftPrompt)
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Play' }))
			.expectExact(PlayInstance)
			.fail(PlayInstance, new MinecraftAccountRequired())
			.expect(minecraftPrompt)
			.toExist(),
	),
)

it.effect('makes a group, groups the library by them, and asks before deleting one', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.click(HtmlLocator.role('button', { name: 'New group' }))
			.expectMount(
				Locator.inside(Locator.tag('form'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.type(HtmlLocator.role('textbox', { name: 'Group name' }), 'Building')
			.click(HtmlLocator.role('button', { name: 'Save' }))
			.expectExact(SaveLibraryDisplay, CreateInstanceGroup)
			.resolve(SaveLibraryDisplay, Component.noop)
			.resolve(CreateInstanceGroup, Component.noop)
			.loaded('groups', {
				groups: [
					{ id: FAVORITES_GROUP_ID, name: 'Favorites' },
					{ id: 'building', name: 'Building' },
				],
				memberships: { Survival: ['building'] },
			})
			.expect(HtmlLocator.role('button', { name: 'Collapse group' }))
			.toHaveCount(2)
			.click(HtmlLocator.role('button', { name: 'Delete group' }))
			.expect(openModal('the delete group prompt', 'Delete group'))
			.toExist(),
	),
)

it.effect("shows a Core's servers as last seen while the Core is off", () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.loaded('servers', { coreId: 'home' }, [onCore('Lobby').server])
			.loaded('reachable', { coreId: 'home' }, 'offline')
			.expect(card('Lobby'))
			.toExist()
			.expect(Locator.text('Fabric 1.21.1 · Home'))
			.toExist(),
	),
)

const skyblock = share('Skyblock')

it.effect('offers to install a share until this computer has it', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.loaded('shares', [skyblock])
			.click(HtmlLocator.role('button', { name: 'Install Skyblock' }))
			.expect(
				child('the install', ({ source }) =>
					Equal.equals(source, JoinSource.cases.Joined.make({ share: skyblock })),
				),
			)
			.toExist()
			.loaded('instances', [
				instance('Skyblock here', {
					sharedInstance: {
						id: 'Skyblock',
						role: 'member',
						managerId: 'friend',
						serverManagerName: null,
						serverManagerIconUrl: null,
						linkedUserId: 'me',
						status: 'upToDate',
						appliedVersion: 1,
						latestVersion: 1,
						restoredFromRemote: false,
					},
				}),
			])
			.expect(HtmlLocator.role('button', { name: 'Install Skyblock' }))
			.toBeAbsent(),
	),
)

it.effect('asks before leaving a share it has not installed', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.loaded('shares', [skyblock])
			.click(HtmlLocator.role('menuitem', { name: 'Leave shared instance' }))
			.expect(openModal('the leave prompt', 'Leave shared instance'))
			.toExist()
			.childEmit(ConfirmModal, 'give-up-share', ConfirmModalEvents.Proceed())
			.expectExact(GiveUpShare)
			.resolve(GiveUpShare, Component.noop),
	),
)
