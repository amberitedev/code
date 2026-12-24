import type { Server } from '@amberite/contracts/core'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { CopyText } from '../../CopyText.ts'
import { englishIntl } from '../../i18n.ts'
import { copiedAddress } from '../copiedAddress.ts'
import { ServerListing } from './ServerListing.ts'

const server = {
	serverId: 'survival',
	name: 'Survival',
	loader: 'fabric',
	loaderVersion: '0.16.0',
	gameVersion: '1.21.1',
	needsSetup: false,
	upstream: null,
	icon: null,
	net: { ip: '192.168.1.5', port: 25565, outside: null },
} as unknown as Server

it.effect('the card opens the server, and its address is copied instead', () =>
	Effect.map(HtmlScene.make(ServerListing, { coreId: 'home', coreName: 'Home', server }), (s) => {
		s.shared(I18n, englishIntl)
			.expect(HtmlLocator.role('link', { name: 'Survival' }))
			.toHaveAttribute('href', '/hosting/manage/survival')
			.click(HtmlLocator.role('button', { name: '192.168.1.5:25565' }))
			.expectExact(CopyText.make({ text: '192.168.1.5:25565' }))
			.resolve(CopyText, Component.noop)
			.sent(Notifications, copiedAddress(englishIntl))
	}),
)
