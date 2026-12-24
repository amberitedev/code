import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import type { User } from '@amberite/contracts/backend'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'
import { AccountMenu, KeptAccounts, SignIn, SignOut } from './AccountButton.ts'
import {
	MinecraftAccountsCardNoDeps,
	MinecraftSignInErrorModal,
	SetActiveMinecraftAccount,
	SignInToMinecraft,
} from './MinecraftAccounts.ts'
import { OnboardingSidebarNoDeps, SetChecklistDismissed } from './Onboarding.ts'
import {
	CancelSignIn,
	SignInRequiredModalEvents,
	SignInRequiredModalNoDeps,
} from './SignInRequiredModal.ts'

const user = (id: string, username: string): User => ({
	id,
	username,
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T00:00:00Z',
	role: 'developer',
	email: null,
	emailVerified: null,
	hasPassword: null,
	hasTotp: null,
	allowFriendRequests: null,
})

it.effect('signs in from the rail when no account is kept', () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: null, saved: [], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', { _tag: 'SignedOut' })
				.click(HtmlLocator.role('button', { name: 'Sign into Modrinth' }))
				.expectExact(SignIn)
				.resolve(SignIn, false),
	),
)

const unreachable = new SignInFailed({ reason: 'unreachable', detail: 'connection refused' })

it.effect('says why a sign-in failed', () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: null, saved: [], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', { _tag: 'SignedOut' })
				.click(HtmlLocator.role('button', { name: 'Sign into Modrinth' }))
				.expectExact(SignIn)
				.fail(SignIn, unreachable)
				.sent(
					Notifications,
					NotificationChange.Added({
						notification: signInFailedNotification(englishIntl, unreachable),
					}),
				),
	),
)

it.effect("the signed-in account's menu views the profile and signs out", () =>
	Effect.map(
		HtmlScene.make(AccountMenu, { signedIn: 'me', saved: ['alt'], developerMode: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('account', {
					_tag: 'Known',
					user: user('me', 'steve'),
					preferences: {},
					cores: [],
					shares: [],
				})
				.expect(HtmlLocator.role('link', { name: 'View profile' }))
				.toHaveAttributes({ href: '/user/steve' })
				.click(HtmlLocator.role('button', { name: 'Sign out' }))
				.expectExact(SignOut)
				.resolve(SignOut, { _tag: 'Done' }),
	),
)

it.effect('the menu names the other accounts kept, to switch to', () =>
	Effect.map(HtmlScene.make(KeptAccounts, { ids: ['alt'] }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('users', [user('alt', 'alex')])
			.click(HtmlLocator.role('button', { name: 'alex' }))
			.emitted({ _tag: 'Switch', userId: 'alt' }),
	),
)

it.effect('plays as the account picked in the sidebar', () =>
	Effect.map(HtmlScene.make(MinecraftAccountsCardNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('accounts', [
				{ id: '00000000-0000-4000-8000-000000000001', name: 'Steve', active: true },
				{ id: '00000000-0000-4000-8000-000000000002', name: 'Alex', active: false },
			])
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
			.resolve(SignInToMinecraft, Component.noop)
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
	Effect.map(HtmlScene.make(OnboardingSidebarNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('onboarding', {
				createdInstance: true,
				signedIntoMinecraft: false,
				signedIntoAccount: false,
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

it.effect('a feature that needs an account goes on once the browser signs in', () =>
	Effect.map(HtmlScene.make(SignInRequiredModalNoDeps, { open: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.click(HtmlLocator.role('button', { name: 'Sign in to Modrinth' }))
			.expectExact(SignIn)
			.expect(Locator.text('Continue in your browser'))
			.toExist()
			.resolve(SignIn, true)
			.emitted(SignInRequiredModalEvents.SignedIn()),
	),
)

it.effect('a canceled browser sign-in asks again instead of going on', () =>
	Effect.map(HtmlScene.make(SignInRequiredModalNoDeps, { open: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.click(HtmlLocator.role('button', { name: 'Sign in to Modrinth' }))
			.expectExact(SignIn)
			.resolve(SignIn, false)
			.expect(HtmlLocator.role('button', { name: 'Sign in to Modrinth' }))
			.toExist(),
	),
)

it.effect('canceling the browser sign-in stops it and closes', () =>
	Effect.map(HtmlScene.make(SignInRequiredModalNoDeps, { open: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.click(HtmlLocator.role('button', { name: 'Create an account' }))
			.expectExact(SignIn)
			.click(HtmlLocator.role('button', { name: 'Cancel' }))
			.expectHas(CancelSignIn)
			.emitted(SignInRequiredModalEvents.Hide())
			.resolve(CancelSignIn, Component.noop)
			.resolve(SignIn, false),
	),
)
