import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import type { User } from '@amberite/contracts/backend'
import { TrailingKeys } from '@amberite/ui/components/floating/ActionMenu'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Menu, MenuEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'
import { SignIn } from '../sign-in.ts'
import { AccountWindows, OpenedSignIn } from '../windows.ts'
import { AccountMenu, RemoveAccount, SignOut, SwitchAccount } from './AccountButton.ts'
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

it.effect('signs in with an account of the launcher and goes on', () =>
	Effect.map(signInModal, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Steve' }))
			.expectExact(SignIn.make({ minecraftId: steve.id }))
			.resolve(SignIn, true)
			.emitted(SignInModalEvents.SignedIn()),
	),
)

it.effect("closing Microsoft's window asks again instead of going on", () =>
	Effect.map(signInModal, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Add account' }))
			.expectExact(SignIn.make({ minecraftId: null }))
			.expect(Locator.text('Waiting for confirmation...'))
			.toExist()
			.resolve(SignIn, false)
			.expect(HtmlLocator.role('button', { name: 'Steve' }))
			.toBeDisabled(false),
	),
)

it.effect('says that an account is required only when something needs one', () =>
	Effect.map(HtmlScene.make(SignInModalNoDeps, { open: true, required: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('accounts', [])
			.expect(Locator.text(/You'll need to sign into/))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Sign in to Amberite' }))
			.expectExact(SignIn.make({ minecraftId: null }))
			.expect(Locator.text('Waiting for confirmation...'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Cancel' }))
			.emitted(SignInModalEvents.Hide())
			.resolve(SignIn, false),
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

it.effect('signs in from the rail when no account is kept', () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: null, saved: [], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', { _tag: 'SignedOut' })
				.click(HtmlLocator.role('button', { name: 'Sign into Amberite' }))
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
				.expect(Locator.text('Switching accounts...'))
				.toExist()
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

it.effect('says why the account could not be switched', () =>
	Effect.map(HtmlScene.make(MinecraftAccountsCardNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('accounts', [steve, alex])
			.click(HtmlLocator.role('button', { name: 'Alex' }))
			.expectExact(SetActiveMinecraftAccount)
			.fail(SetActiveMinecraftAccount, 'disk full')
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'An error occurred', text: 'disk full', type: 'error' },
				}),
			),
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
			.resolve(SignInToMinecraft, Component.noop)
			.expect(HtmlLocator.role('button', { name: 'Sign in to Minecraft' }))
			.toBeDisabled(false),
	),
)

it.effect('explains a Minecraft sign-in failure it knows', () =>
	Effect.map(
		HtmlScene.make(MinecraftSignInErrorModal, {
			failure: new MinecraftSignInFailed({ reason: 'clockOutOfSync', detail: 'XSTS 401' }),
			signingIn: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expect(Locator.text('system clock or time zone', { exact: false }))
				.toExist(),
	),
)

it.effect('the checklist shows the steps left, and dismissing it shows who plays', () =>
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
			.expect(HtmlLocator.role('heading', { name: 'Playing as' }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Dismiss' }))
			.expectExact(SetChecklistDismissed)
			.resolve(SetChecklistDismissed, Component.noop)
			.loaded('dismissed', true)
			.expect(HtmlLocator.role('heading', { name: 'Playing as' }))
			.toExist(),
	),
)
