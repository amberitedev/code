import type { StartupFailure } from '@amberite/contracts/desktop'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component, Subscription } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../i18n.ts'
import { CancelDirectoryChange, RetryStartup, Startup } from './startup.ts'

const startup = Subscription.keyOf('startup', null)
const starting = HtmlLocator.role('progressbar', { name: 'Starting' })
const page = HtmlLocator.role('main')

const scene = (steps: (scene: HtmlScene.Steps<typeof Startup>) => void) =>
	Effect.map(
		HtmlScene.make(Startup, { windowControls: false }, { slots: (h) => ({ default: h.main() }) }),
		(scene) => steps(scene.shared(I18n, englishIntl)),
	)

it.effect('shows the splash half a second at least, over the page once the App has started', () =>
	scene((s) =>
		s
			.expect(starting)
			.toExist()
			.expect(page)
			.toBeAbsent()
			.subscription(startup, { _tag: 'ChangedStartup', startup: { _tag: 'Ready' } })
			.expect(page)
			.toExist()
			.expect(starting)
			.toExist()
			.subscription(Subscription.keyOf('shown', null), { _tag: 'ShownLongEnough' })
			.expect(starting)
			.toBeAbsent(),
	),
)

const failed = (reason: StartupFailure) =>
	({ _tag: 'ChangedStartup', startup: { _tag: 'Failed', reason } }) as const

it.effect('shows why the start failed, and Retry starts it again', () =>
	scene((s) =>
		s
			.subscription(startup, failed({ _tag: 'DirectoryMoveNoSpace' }))
			.expect(HtmlLocator.role('alert'))
			.toHaveText(/Could not change app directory.*there is not enough space/)
			.click(HtmlLocator.role('button', { name: 'Retry directory change' }))
			.expectExact(RetryStartup)
			.resolve(RetryStartup, Component.noop)
			.subscription(startup, { _tag: 'ChangedStartup', startup: { _tag: 'Starting' } })
			.expect(starting)
			.toExist(),
	),
)

it.effect('calls off a failed move of the data folder', () =>
	scene((s) =>
		s
			.subscription(startup, failed({ _tag: 'DirectoryMoveFailed' }))
			.click(HtmlLocator.role('button', { name: 'Cancel directory change' }))
			.expectExact(CancelDirectoryChange)
			.resolve(CancelDirectoryChange, Component.noop),
	),
)

it.effect('says how to fix a start that failed for another reason, with no move to cancel', () =>
	scene((s) =>
		s
			.subscription(startup, failed({ _tag: 'Unknown', detail: 'The data folder is in use' }))
			.expect(HtmlLocator.role('alert'))
			.toHaveText(/Error initializing Amberite.*Redownloading the app/)
			.expect(HtmlLocator.role('button', { name: 'Cancel directory change' }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Retry' }))
			.expectExact(RetryStartup)
			.resolve(RetryStartup, Component.noop),
	),
)
