import { ListedCore, User } from '@amberite/contracts/backend'
import { Friend } from '@amberite/contracts/desktop'
import {
	ContentRow,
	Instance,
	InstanceFileItem,
	InstanceWorld,
	SharedInstanceHistoryEntry,
	SharedInstanceInvite,
	SharedInstanceUsers,
} from '@amberite/contracts/engine'
import { Onboarding } from '@amberite/contracts/host'
import { ClientSettings } from '@amberite/contracts/settings'
import * as Schema from 'effect/Schema'

/** An instance in the signed-in account's App, with what its tabs list. */
const FixtureInstance = Schema.Struct({
	instance: Instance,
	content: Schema.Array(ContentRow),
	worlds: Schema.Array(InstanceWorld),
	/** What its folder holds. */
	files: Schema.Array(InstanceFileItem),
	/** Who it is shared with, when it is shared. */
	sharedWith: Schema.NullOr(SharedInstanceUsers),
	/** Its share's invite links. */
	invites: Schema.Array(SharedInstanceInvite),
	/** Its share's versions, newest first. */
	history: Schema.Array(SharedInstanceHistoryEntry),
})

/**
 * What exists for one App in a fixture, in the shapes the App receives: its account, friends,
 * instances and Cores. It says what exists, not how anything answers: the fakes read it, and so
 * can the ways that seed a real stack.
 */
export const FixtureState = Schema.Struct({
	/** The signed-in account, or null when signed out. */
	me: Schema.NullOr(User),
	/** Every other account the App can look up. */
	users: Schema.Array(User),
	friends: Schema.Array(Friend),
	settings: ClientSettings,
	onboarding: Onboarding,
	instances: Schema.Array(FixtureInstance),
	cores: Schema.Array(ListedCore),
})
export type FixtureState = typeof FixtureState.Type
