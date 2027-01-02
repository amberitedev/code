import { CoreOffline } from '@amberite/client-runtime/instances'
import type { AccessibleShare, JoinPreview } from '@amberite/client-runtime/queries/sharing'
import type { ListedCore } from '@amberite/contracts/backend'
import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID, MinecraftAccountRequired } from '@amberite/contracts/playing'
import { FitActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { GroupedRows, GroupedRowsEvents } from '@amberite/ui/components/base/GroupedRows'
import { OpenMenusOnShiftEnter } from '@amberite/ui/components/floating/ActionMenu'
import { GroupHeader, GroupHeaderEvents } from '@amberite/ui/components/base/GroupHeader'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { AnimateHeight, AnimateWidth } from '@amberite/ui/composables/animated-size'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Command, Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Menu, SortableList, SortableListEvents, Tabs, TabsEvents } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { InstallShare, JoinShare, JoinShareEvents } from '../../sharing/components/JoinShare.ts'
import {
	CreateInstanceGroup,
	DeleteInstanceGroup,
	GiveUpShare,
	PlayInstance,
	SetGroupMemberships,
	SetInstanceGroupOrder,
	SetInstanceHidden,
	SkipWelcome,
	StopInstance,
} from '../commands.ts'
import { SaveLibraryView } from '../keptLibraryView.ts'
import { defaultLibraryView, type LibraryView, UNGROUPED } from '../library.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { instance, onCore, share } from '../testInstance.ts'
import { MeasureJumpColumns } from './JumpIn.ts'
import { LibraryEvents, LibraryNoDeps } from './Library.ts'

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

/** The toolbar over a tab with entries: its search field and menus each run a mount. */
const withToolbar = (s: HtmlScene.Steps<typeof LibraryNoDeps>) =>
	s
		.expectMount(FocusInputOnClick({}))
		.expectMount(HtmlLocator.role('button', { name: /^Sort:/ }), AnimateWidth({}))
		.expectMount(HtmlLocator.role('button', { name: /^Group by/ }), AnimateWidth({}))

/** A tab with entries in one group, whose cards run mounts too. */
const withCards = (s: HtmlScene.Steps<typeof LibraryNoDeps>) =>
	withToolbar(s).expectMount(OpenMenusOnShiftEnter({})).expectMount(AnimateHeight({}))

const listed = (s: HtmlScene.Steps<typeof LibraryNoDeps>, instances: ReadonlyArray<Instance>) =>
	withCards(s.loaded('instances', instances))

/** An open child modal. A Scene draws a child component as a node of its props. */
const openModal = (description: string, title?: string) =>
	Locator.make(description, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter(
			(node) =>
				node.tag === undefined &&
				node.props?.['open'] === true &&
				(title === undefined || [node.props['title'], node.props['header']].includes(title)),
		)
	})

const minecraftPrompt = openModal('the open Minecraft account prompt')

const card = (name: string) => HtmlLocator.role('link', { name: `Open ${name}` })

const scene = (
	steps: (scene: HtmlScene.Steps<typeof LibraryNoDeps>) => void,
	{
		createdInstance = true,
		view = defaultLibraryView,
	}: Partial<{
		readonly createdInstance: boolean
		readonly view: LibraryView
	}> = {},
) =>
	Effect.map(HtmlScene.make(LibraryNoDeps, {}), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('view', view)
				.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'online' })
				.loaded('runs', [])
				.loaded('onboarding', {
					createdInstance,
					signedIntoMinecraft: true,
					showChecklist: false,
				})
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('hidden', ['Hidden'])
				.keepPending('settings')
				.loaded('cores', [home])
				.loaded('servers', { coreId: 'home' }, [])
				.loaded('shares', [])
				.loaded('groups', { groups: [], memberships: {} }),
		),
	)

it.effect('welcomes a user with no instances and asks to create one', () =>
	scene(
		(s) =>
			s
				.loaded('instances', [])
				.expect(HtmlLocator.role('heading', { name: 'Welcome to Amberite' }))
				.toExist()
				.click(HtmlLocator.role('button', { name: 'Create an instance' }))
				.emitted(LibraryEvents.RequestedNewInstance()),
		{ createdInstance: false },
	),
)

it.effect('skips the welcome screen from its menu', () =>
	scene(
		(s) =>
			s
				.loaded('instances', [])
				.childEmit(Menu, 'create', { _tag: 'Picked', value: 'skip' })
				.expectExact(SkipWelcome)
				.resolve(SkipWelcome, Component.noop),
		{ createdInstance: false },
	),
)

it.effect('says each tab is empty once the user has had an instance', () =>
	scene((s) =>
		s
			.loaded('instances', [])
			.expect(HtmlLocator.role('heading', { name: 'No instances yet' }))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'New instance' }))
			.toHaveCount(1)
			.childEmit(
				Tabs,
				'tabs',
				TabsEvents.Selected({ value: 'cloud', activationDirection: 'right' }),
			)
			.resolve(SaveLibraryView, Component.noop)
			.expect(HtmlLocator.role('heading', { name: 'No shared instances available' }))
			.toExist(),
	),
)

it.effect('moves a group of the user', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.loaded('groups', {
				groups: [
					{ id: FAVORITES_GROUP_ID, name: 'Favorites' },
					{ id: 'building', name: 'Building' },
					{ id: 'farming', name: 'Farming' },
				],
				memberships: {},
			})
			.expectMount(AnimateHeight({}))
			.childEmit(SortableList, SortableListEvents.Reordered({ from: 1, to: 0 }))
			.resolve(SaveLibraryView, Component.noop)
			.expectExact(SetInstanceGroupOrder)
			.resolve(SetInstanceGroupOrder, Component.noop)
			.childEmit(GroupHeader, 'header:farming', GroupHeaderEvents.MovedUp())
			.resolve(SaveLibraryView, Component.noop)
			.expectExact(SetInstanceGroupOrder)
			.resolve(SetInstanceGroupOrder, Component.noop),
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
			.toExist()
			.resolve(SaveLibraryView, Component.noop),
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

const ungroupedAt = (place: number): LibraryView => ({
	...defaultLibraryView,
	displays: {
		...defaultLibraryView.displays,
		installed: {
			...defaultLibraryView.displays.installed,
			groupBy: 'group',
			ungroupedAt: place,
		},
	},
})

it.effect('keeps the ungrouped instances after the same groups when one goes', () =>
	scene(
		(s) =>
			listed(s, [instance('Survival')])
				.loaded('groups', {
					groups: [
						{ id: 'building', name: 'Building' },
						{ id: 'farming', name: 'Farming' },
					],
					memberships: {},
				})
				.expectMount(AnimateHeight({}))
				.childEmit(
					GroupHeader,
					'header:building',
					GroupHeaderEvents.RequestedDelete({ shift: false }),
				)
				.resolve(DeleteInstanceGroup, Component.noop)
				.expectExact(SaveLibraryView.make({ view: ungroupedAt(0) }))
				.resolve(SaveLibraryView, Component.noop),
		{ view: ungroupedAt(1) },
	),
)

it.effect('makes a group, and asks before deleting one with instances', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.click(HtmlLocator.role('button', { name: 'New group' }))
			.expectMount(
				Locator.inside(Locator.tag('form'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.expectMount(
				Locator.inside(Locator.className('h-[400px]'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.type(HtmlLocator.role('textbox', { name: 'Group name' }), 'Building')
			.click(HtmlLocator.role('button', { name: 'Create group' }))
			.expectExact(CreateInstanceGroup)
			.resolve(CreateInstanceGroup, 'building')
			.loaded('groups', {
				groups: [
					{ id: FAVORITES_GROUP_ID, name: 'Favorites' },
					{ id: 'building', name: 'Building' },
				],
				memberships: { Survival: ['building'] },
			})
			.expectMount(AnimateHeight({}))
			.childEmit(
				GroupHeader,
				'header:building',
				GroupHeaderEvents.RequestedDelete({ shift: false }),
			)
			.expect(openModal('the delete group prompt', 'Delete group'))
			.toExist()
			.click(button('Delete group'))
			.expectExact(DeleteInstanceGroup)
			.resolve(DeleteInstanceGroup, Component.noop)
			.expect(openModal('the delete group prompt', 'Delete group'))
			.toBeAbsent(),
	),
)

it.effect('puts the picked instances in a new group at once', () =>
	scene((s) =>
		listed(s, [instance('Survival'), instance('Creative')])
			.click(circle(0))
			.expectMount(FitActionBar({}))
			.click(button('Group'))
			.expectExact(CreateInstanceGroup)
			.resolve(CreateInstanceGroup, 'new')
			.resolve(SaveLibraryView, Component.noop)
			.expect(button('Group'))
			.toBeAbsent(),
	),
)

it.effect('says where a hidden instance went', () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.childEmit(Menu, `menu:${UNGROUPED}:Survival`, { _tag: 'Picked', value: 'hide' })
			.expectExact(SetInstanceHidden)
			.resolve(SetInstanceHidden, Component.noop)
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Hidden from library',
						text: 'You can show it again in Settings > Behavior.',
						type: 'success',
					},
				}),
			),
	),
)

it.effect('moves the dropped cards to the group, all in one go', () =>
	scene(
		(s) =>
			listed(s, [instance('Survival'), instance('Creative')])
				.loaded('groups', { groups: [{ id: 'building', name: 'Building' }], memberships: {} })
				.expectMount(AnimateHeight({}))
				.childEmit(
					GroupedRows,
					'groups',
					GroupedRowsEvents.Moved({
						ids: [`${UNGROUPED}:Survival`, `${UNGROUPED}:Creative`],
						group: 'building',
						copy: false,
					}),
				)
				.expectExact(
					SetGroupMemberships.make({
						updates: [
							{ instanceId: 'Survival', groupIds: ['building'] },
							{ instanceId: 'Creative', groupIds: ['building'] },
						],
					}).pipe(
						Command.match({
							onSuccess: LibraryMessage.PlacedCards,
							onFailure: LibraryMessage.FailedAction,
						}),
					),
				)
				.resolve(SetGroupMemberships, Component.noop),
		{
			view: {
				...defaultLibraryView,
				displays: {
					...defaultLibraryView.displays,
					installed: { ...defaultLibraryView.displays.installed, groupBy: 'group' },
				},
			},
		},
	),
)

it.effect("shows a Core's servers as last seen while the Core is off", () =>
	scene((s) =>
		listed(s, [instance('Survival')])
			.loaded('servers', { coreId: 'home' }, [onCore('Lobby').server])
			.loadFailed('servers', { coreId: 'home' }, new CoreOffline({ coreId: 'home' }))
			.expect(card('Lobby'))
			.toExist()
			.expect(Locator.text('Offline · Home'))
			.toExist(),
	),
)

const skyblock = share('Skyblock')
const oneblock = share('Oneblock')

/** The library on its Cloud tab, with these shares to install. */
const cloud = (s: HtmlScene.Steps<typeof LibraryNoDeps>, shares: ReadonlyArray<AccessibleShare>) =>
	withCards(
		s
			.loaded('instances', [instance('Survival')])
			.loaded('shares', shares)
			.loaded('owners', []),
	)
const onCloud = { view: { ...defaultLibraryView, tab: 'cloud' as const } }

const button = (name: string) => HtmlLocator.role('button', { name })

/** The spinner on a card that says its share waits. */
const pending = HtmlLocator.role('img', { name: 'Pending install' })

/** The circle that picks the card at `index`. */
const circle = (index: number) =>
	Locator.make(`the circle of card ${index}`, (root) =>
		Locator.all(root, button('Select instance')).slice(index, index + 1),
	)

const previewOf = ({ id, name, loader, gameVersion }: AccessibleShare): JoinPreview => ({
	sharedInstanceId: id,
	name,
	loader,
	gameVersion,
	iconUrl: null,
	modCount: 3,
	contentVersionIds: [],
	externalFiles: [],
	inviter: null,
	managerId: null,
	serverManagerName: null,
	serverManagerIconUrl: null,
	instanceIconUrl: null,
	instanceIconConfig: null,
	installed: null,
})

it.effect('marks every picked share as pending from the click on Install', () =>
	scene(
		(s) =>
			cloud(s, [skyblock, oneblock, share('Left alone')])
				.click(circle(2))
				.expectMount(FitActionBar({}))
				.click(button('Select Oneblock'))
				.click(button('Install'))
				.expect(pending)
				.toHaveCount(2)
				// Accepting one starts its install and asks about the next.
				.childEmit(
					JoinShare,
					'install',
					JoinShareEvents.Accepted({ preview: previewOf(skyblock), sandbox: false }),
				)
				.expectExact(InstallShare)
				.resolve(InstallShare, 'local:1')
				.childEmit(JoinShare, 'install', JoinShareEvents.Skipped())
				.expect(pending)
				.toHaveCount(1)
				// The second one is back to what it installs.
				.click(button('Deselect Skyblock'))
				.click(button('Deselect Oneblock'))
				.expect(button('Install Oneblock'))
				.toExist(),
		onCloud,
	),
)

it.effect('asks before leaving a share it has not installed', () =>
	scene(
		(s) =>
			cloud(s, [skyblock])
				.childEmit(Menu, 'menu:none::Skyblock', { _tag: 'Picked', value: 'give-up' })
				.expect(openModal('the leave prompt', 'Leave shared instance'))
				.toExist()
				.click(button('Leave'))
				.expectExact(GiveUpShare)
				.resolve(GiveUpShare, Component.noop),
		onCloud,
	),
)

const castle = (locked: boolean) => ({
	instanceId: 'Survival',
	iconUrl: null,
	world: {
		key: 'singleplayer:Castle',
		name: 'Castle',
		lastPlayed: DateTime.makeUnsafe(1),
		icon: null,
		displayStatus: 'normal' as const,
		kind: {
			_tag: 'Singleplayer' as const,
			path: 'Castle',
			gameMode: 'survival' as const,
			hardcore: false,
			locked,
		},
	},
})

const jumpIn = (
	steps: (scene: HtmlScene.Steps<typeof LibraryNoDeps>) => void,
	settings: Partial<typeof clientSettings> = {},
) =>
	scene((s) => steps(s.loaded('settings', { ...clientSettings, ...settings })), {
		view: { ...defaultLibraryView, search: 'nothing' },
	})

it.effect('starts a world from Jump in, and stops the game it is open in', () =>
	jumpIn((s) =>
		withToolbar(s.loaded('instances', [instance('Survival')]))
			.loaded('recent', [castle(false)])
			.loaded('gameVersions', [])
			.expectMount(MeasureJumpColumns({}))
			.click(button('Play'))
			.expectExact(PlayInstance)
			.resolve(PlayInstance, Component.noop)
			.loaded('processes', [
				{
					processId: 'game',
					instanceId: 'Survival',
					instancePath: 'Survival',
					instanceName: 'Survival',
					startTime: DateTime.makeUnsafe(2),
					stop: 'ask' as const,
				},
			])
			.click(button('Stop'))
			.expectExact(StopInstance)
			.resolve(StopInstance, Component.noop),
	),
)
