import { Option, Schema } from 'effect'
import { Atom } from 'effect/reactivity'

/**
 * What vueuse's `useStorage(key, fallback)` gave: a value kept as JSON under `key`. It is read on
 * first use, which writes `fallback` when the key is missing, as `useStorage` did; a value that
 * does not decode reads as `fallback`. Writing it writes the storage. Share it with
 * `UiAtom.share(atom, { name })` and write it with `Key.set(value)`.
 */
export const storageAtom = <S extends Schema.Codec<unknown, unknown>>(
	key: string,
	schema: S,
	fallback: S['Type'],
	storage: () => Storage = () => localStorage,
) => {
	const decode = Schema.decodeUnknownOption(schema)
	const write = (value: S['Type']) => {
		try {
			storage().setItem(key, JSON.stringify(value))
		} catch {}
	}
	const read = (): S['Type'] => {
		try {
			const raw = storage().getItem(key)
			if (raw === null) {
				write(fallback)
				return fallback
			}
			const parsed: unknown = JSON.parse(raw)
			return Option.getOrElse(decode(parsed), () => fallback)
		} catch {
			return fallback
		}
	}
	return Atom.writable(read, (ctx, value: S['Type']) => {
		write(value)
		ctx.setSelf(value)
	}).pipe(Atom.keepAlive)
}
