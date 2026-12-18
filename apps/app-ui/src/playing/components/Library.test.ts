import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID, MinecraftAccountRequired } from '@amberite/contracts/playing'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { SortableList, SortableListEvents } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { CreateInstanceGroup, PlayInstance, SetInstanceGroupOrder } from '../commands.ts'
import { defaultLibraryDisplay } from '../library.ts'
import { instance } from '../testInstance.ts'
import { LibraryEvents, LibraryNoDeps, LoadLibraryDisplay, SaveLibraryDisplay } from './Library.ts'

/** Instances on screen: the search field focuses its input on click. */
const listed = (s: HtmlScene.Steps<typeof LibraryNoDeps>, instances: ReadonlyArray<Instance>) =>
	s.loaded('instances', instances)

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
				(title === undefined || node.props['title'] === title),
		)
	})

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

it.effect('lists the hidden instances on their own, to bring them back', () =>
	scene((s) =>
		listed(s, [instance('Survival'), instance('Hidden')])
			.click(HtmlLocator.role('button', { name: 'Hidden (1)' }))
			.expect(card('Hidden'))
			.toExist()
			.expect(card('Survival'))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Hidden (1)' }))
			.expect(card('Survival'))
			.toExist()
			.expect(card('Hidden'))
			.toBeAbsent(),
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
