import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export interface ServerPreferences {
	readonly hideSubdomainLabel: boolean
	readonly ramAsNumber: boolean
	readonly warnOnIncompatibleContent: boolean
}

const DEFAULTS: ServerPreferences = {
	hideSubdomainLabel: false,
	ramAsNumber: false,
	warnOnIncompatibleContent: true,
}

const storageKey = (serverId: string) => `pyro-server-${serverId}-preferences`

// As vueuse's `useStorage` with `mergeDefaults` did: stored fields over the defaults, and the
// defaults written on the first read of a server that has none.
const read = (serverId: string): ServerPreferences => {
	try {
		const raw = localStorage.getItem(storageKey(serverId))
		if (raw === null) {
			localStorage.setItem(storageKey(serverId), JSON.stringify(DEFAULTS))
			return DEFAULTS
		}
		const stored: unknown = JSON.parse(raw)
		return typeof stored === 'object' && stored !== null ? { ...DEFAULTS, ...stored } : DEFAULTS
	} catch {
		return DEFAULTS
	}
}

const serverPreferencesAtom = Atom.family((serverId: string) =>
	Atom.writable(
		() => read(serverId),
		(ctx, value: ServerPreferences) => {
			try {
				localStorage.setItem(storageKey(serverId), JSON.stringify(value))
			} catch {}
			ctx.setSelf(value)
		},
	).pipe(Atom.keepAlive),
)

/**
 * A server's display preferences on this computer. A reader picks the server:
 * `reads: { preferences: { owner: ServerPreferencesKey, select: (_, props) => props.serverId } }`,
 * and writes with `ServerPreferencesKey.set(serverId, next)`.
 */
export const ServerPreferencesKey = UiAtom.family(serverPreferencesAtom, {
	name: 'ServerPreferences',
})
