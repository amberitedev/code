import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Query } from 'effect/ui'

/** How one server is shown on this computer. */
export const Preferences = Schema.Struct({
	warnOnIncompatibleContent: Schema.Boolean,
	ramAsNumber: Schema.Boolean,
})

export const DEFAULT_PREFERENCES: typeof Preferences.Type = {
	warnOnIncompatibleContent: true,
	ramAsNumber: false,
}

const Saved = Schema.fromJsonString(Preferences)
const decode = Schema.decodeOption(Saved)
const encode = Schema.encodeSync(Saved)

const keyOf = (serverId: string) => `server-${serverId}-preferences`

export const readPreferences = (serverId: string) => {
	try {
		return Option.getOrElse(
			decode(globalThis.localStorage.getItem(keyOf(serverId)) ?? ''),
			() => DEFAULT_PREFERENCES,
		)
	} catch {
		return DEFAULT_PREFERENCES
	}
}

export const writePreferences = (serverId: string, preferences: typeof Preferences.Type) =>
	globalThis.localStorage.setItem(keyOf(serverId), encode(preferences))

/** A server's preferences, read again when its settings save them. */
export class ServerPreferences extends Query.Service<ServerPreferences>()(
	'servers/ServerPreferences',
	{ args: { serverId: Schema.String }, success: Preferences, staleTime: 'Infinity' },
) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ serverId }) => Effect.sync(() => readPreferences(serverId))),
	)
}
