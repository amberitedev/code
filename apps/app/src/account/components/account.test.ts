import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import type { User } from '@amberite/contracts/backend'
import { TrailingKeys } from '@amberite/ui/components/floating/ActionMenu'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Checkbox, Menu, MenuEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { notLinkedNotification, signInFailedNotification } from '../sign-in-failure.ts'
import { LinkMinecraftAccounts, SignIn } from '../sign-in.ts'
import { AccountWindows, AnsweredAlsoYours, AskedAlsoYours, OpenedSignIn } from '../windows.ts'
import { AccountMenu, RemoveAccount, SignOut, SwitchAccount } from './AccountButton.ts'
import { AlsoYoursModalNoDeps } from './AlsoYoursModal.ts'
import {
	MinecraftAccountsCardNoDeps,
	MinecraftSignInErrorModal,
	SetActiveMinecraftAccount,
	SignInToMinecraft,
} from './MinecraftAccounts.ts'
import { OnboardingSidebarNoDeps, SetChecklistDismissed } from './Onboarding.ts'
import { SignInModalEvents, SignInModalNoDeps } from './SignInModal.ts'

const user = (id: string, username: string): User => ({
	id,
	username,
	displayName: null,
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T00:00:00Z',
	role: 'developer',
	allowFriendRequests: null,
})

const picked = (value: string) => MenuEvents.Picked({ value })

const steve = { id: '00000000-0000-4000-8000-000000000001', name: 'Steve', active: true }
const alex = { id: '00000000-0000-4000-8000-000000000002', name: 'Alex', active: false }

const signInModal = Effect.map(HtmlScene.make(SignInModalNoDeps, { open: true }), (scene) =>
	scene.shared(I18n, englishIntl).loaded('accounts', [alex, steve]),
)

it.effect('a first sign-in asks about the other accounts and goes on', () =>
	Effect.map(signInModal, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Steve' }))
			.expectExact(SignIn.make({ minecraftId: steve.id }))
			.resolve(SignIn, { minecraftId: steve.id, askAboutOthers: true })
			.sent(AccountWindows, AskedAlsoYours({ minecraftId: steve.id }))
			.emitted(SignInModalEvents.SignedIn()),
	),
)

it.effect("closing Microsoft's window asks again instead of going on", () =>
	Effect.map(signInModal, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Use another Minecraft account' }))
			.expectExact(SignIn.make({ minecraftId: null }))
			.expect(Locator.text('Finish signing in in the Microsoft window.'))
			.toExist()
			.resolve(SignIn, null)
			.expect(HtmlLocator.role('button', { name: 'Steve' }))
			.toBeDisabled(false),
	),
)

const rowOf = (name: string) =>
	Locator.and(
		Locator.className('group/button-menu-item'),
		Locator.make(`the row of ${name}`, (root) =>
			Locator.elements(root).filter((element) => Locator.textOf(element).includes(name)),
		),
	)

it.effect('says why a sign-in failed', () =>
	Effect.map(signInModal, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Steve' }))
			.expectExact(SignIn.make({ minecraftId: steve.id }))
			.fail(SignIn, unreachable)
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: signInFailedNotification(englishIntl, unreachable),
				}),
			),
	),
)

it.effect('links only the ticked accounts, and says which were not linked', () =>
	Effect.map(HtmlScene.make(AlsoYoursModalNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(AccountWindows, {
				signIn: { open: false, required: false },
				alsoYours: { open: true, minecraftId: steve.id },
			})
			.loaded('accounts', [steve, alex])
			.childEmit(Checkbox, `tick-${alex.id}`, {
				_tag: 'Toggled',
				checked: true,
			})
			.click(HtmlLocator.role('button', { name: 'Link 1 account' }))
			.expectExact(LinkMinecraftAccounts.make({ ids: [alex.id] }))
			.resolve(LinkMinecraftAccounts, [{ id: alex.id, reason: null }])
			.sent(AccountWindows, AnsweredAlsoYours())
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: notLinkedNotification(
						englishIntl,
						[{ id: alex.id, reason: null }],
						[steve, alex],
					),
				}),
			),
	),
)

it.effect('signs in from the rail when no account is kept', () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: null, saved: [], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', { _tag: 'SignedOut' })
				.click(HtmlLocator.role('button', { name: 'Sign in to Amberite' }))
				.sent(AccountWindows, OpenedSignIn({ required: false })),
	),
)

it.effect("the signed-in account's menu switches between, adds and removes accounts", () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: 'me', saved: ['me', 'alt'], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', {
					_tag: 'Known',
					user: user('me', 'steve'),
					minecraftAccounts: [],
					preferences: {},
					cores: [],
					shares: [],
				})
				.childEmit(
					Menu,
					'account',
					MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: null }),
				)
				.loaded('users', [user('me', 'steve'), user('alt', 'alex')])
				.childEmit(
					Menu,
					'submenu:switch-account',
					MenuEvents.RequestedOpen({ reason: 'item-press', triggerId: null }),
				)
				.expectMount(rowOf('steve'), TrailingKeys({}))
				.expectMount(rowOf('alex'), TrailingKeys({}))
				// The account in use stays as it is.
				.childEmit(Menu, 'submenu:switch-account', picked('account-me'))
				.childEmit(Menu, 'submenu:switch-account', picked('account-alt'))
				.expectExact(SwitchAccount.make({ userId: 'alt' }))
				.resolve(SwitchAccount, { _tag: 'Done' })
				.click(HtmlLocator.role('button', { name: 'Remove account alex' }))
				.expectExact(RemoveAccount.make({ userId: 'alt' }))
				.resolve(RemoveAccount, { _tag: 'Done' })
				.childEmit(Menu, 'submenu:switch-account', picked('add-account'))
				.sent(AccountWindows, OpenedSignIn({ required: false }))
				.childEmit(Menu, 'account', picked('sign-out'))
				.expectExact(SignOut)
				.resolve(SignOut, { _tag: 'Done' }),
	),
)

const unreachable = new SignInFailed({ reason: 'unreachable', detail: 'connection refused' })

it.effect('plays as the account picked in the sidebar', () =>
	Effect.map(HtmlScene.make(MinecraftAccountsCardNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('accounts', [steve, alex])
			.click(HtmlLocator.role('button', { name: 'Alex' }))
			.expectExact(SetActiveMinecraftAccount)
			.resolve(SetActiveMinecraftAccount, Component.noop),
	),
)

it.effect('offers a Minecraft sign-in with no account', () =>
	Effect.map(HtmlScene.make(MinecraftAccountsCardNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('accounts', [])
			.expect(Locator.text('Not signed in'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Sign in to Minecraft' }))
			.expectExact(SignInToMinecraft)
			.expect(HtmlLocator.role('button', { name: 'Sign in to Minecraft' }))
			.toBeDisabled()
			.resolve(SignInToMinecraft, { minecraftId: steve.id, askAboutOthers: true })
			.sent(AccountWindows, AskedAlsoYours({ minecraftId: steve.id }))
			.expect(HtmlLocator.role('button', { name: 'Sign in to Minecraft' }))
			.toBeDisabled(false),
	),
)

it.effect('explains a Minecraft sign-in failure it knows', () =>
	Effect.map(
		HtmlScene.make(MinecraftSignInErrorModal, {
			failure: new MinecraftSignInFailed({ reason: 'clockOutOfSync', detail: 'XSTS 401' }),
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expect(Locator.text('system clock or time zone', { exact: false }))
				.toExist()
				.expect(Locator.text('XSTS 401'))
				.toExist(),
	),
)

it.effect('the checklist shows the steps left, and dismisses', () =>
	Effect.map(HtmlScene.make(OnboardingSidebarNoDeps, { onLibrary: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('onboarding', {
				createdInstance: true,
				signedIntoMinecraft: false,
				showChecklist: true,
			})
			.loaded('dismissed', false)
			.expect(HtmlLocator.role('button', { name: 'Create first instance' }))
			.toBeDisabled()
			.expect(HtmlLocator.role('button', { name: 'Sign in to Minecraft' }))
			.toBeDisabled(false)
			.click(HtmlLocator.role('button', { name: 'Dismiss' }))
			.expectExact(SetChecklistDismissed)
			.resolve(SetChecklistDismissed, Component.noop),
	),
)
