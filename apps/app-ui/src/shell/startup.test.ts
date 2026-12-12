import type { StartupFailure } from '@amberite/contracts/desktop'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { Effect } from 'effect'
import { Component, Subscription } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from 'vite-plus/test'

import { englishIntl } from '../i18n.ts'
import { RetryStartup, Startup } from './startup.ts'

const startup = Subscription.keyOf('startup', null)
const starting = HtmlLocator.role('progressbar', { name: 'Starting' })
const page = HtmlLocator.role('main')

const scene = (steps: (scene: HtmlScene.Steps<typeof Startup>) => void) =>
	Effect.runPromise(
		Effect.scoped(
			Effect.map(
				HtmlScene.make(
					Startup,
					{ windowControls: false },
					{ slots: (h) => ({ default: h.main() }) },
				),
				(scene) => steps(scene.shared(I18n, englishIntl)),
			),
		),
	)

it('shows the splash until the App has started, then the page', () =>
	scene((s) =>
		s
			.expect(starting)
			.toExist()
			.expect(page)
			.toBeAbsent()
			.subscription(startup, { _tag: 'ChangedStartup', startup: { _tag: 'Ready' } })
			.expect(starting)
			.toBeAbsent()
			.expect(page)
			.toExist(),
	))

const failed = (reason: StartupFailure) =>
	({ _tag: 'ChangedStartup', startup: { _tag: 'Failed', reason } }) as const

it('shows why the start failed, and Retry starts it again', () =>
	scene((s) =>
		s
			.subscription(startup, failed({ _tag: 'DirectoryMoveNoSpace' }))
			.expect(HtmlLocator.role('alert'))
			.toHaveText(/Amberite could not start.*does not have enough space/)
			.click(HtmlLocator.role('button', { name: 'Retry' }))
			.expectExact(RetryStartup)
			.resolve(RetryStartup, Component.noop)
			.subscription(startup, { _tag: 'ChangedStartup', startup: { _tag: 'Starting' } })
			.expect(starting)
			.toExist(),
	))

it('shows the message of a failure the App cannot name', () =>
	scene((s) =>
		s
			.subscription(startup, failed({ _tag: 'Unknown', detail: 'The data folder is in use' }))
			.expect(HtmlLocator.role('alert'))
			.toHaveText(/Amberite could not start.*The data folder is in use/),
	))
