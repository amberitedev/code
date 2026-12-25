import { NoLoaderVersion } from '@amberite/contracts/playing'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { ActionFailed, RepairInstance } from '../commands.ts'
import { LaunchErrorModalNoDeps } from './LaunchErrorModal.ts'

const reason = 'No loader version selected for Survival'
const repair = HtmlLocator.role('button', { name: 'Repair instance' })

it.effect('offers a repair only when the loader is missing', () =>
	Effect.map(
		HtmlScene.make(LaunchErrorModalNoDeps, {
			failure: new ActionFailed({
				reason,
				problem: new NoLoaderVersion({ instanceId: 'Survival', reason }),
			}),
		}),
		(scene) =>
			scene
				.click(repair)
				.expectExact(RepairInstance.make({ instanceId: 'Survival', force: false }))
				.resolve(RepairInstance, Component.noop)
				.props({ failure: new ActionFailed({ reason: 'Java crashed' }) })
				.expect(Locator.text('Java crashed'))
				.toExist()
				.expect(repair)
				.toBeAbsent(),
	),
)
