import { Effect, Schema } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

/** The error modal's error, as `showError` was given it. */
export interface ShownError {
	readonly error: unknown
	readonly context: unknown
	readonly closable: boolean
	readonly source: unknown
}

/**
 * Which root error modal shows what. `ErrorModal`, `MinecraftAuthErrorModal` and
 * `MinecraftRequiredModal` each read their part and clear it when they close.
 */
export interface ErrorModals {
	readonly error: ShownError | null
	readonly minecraftAuth: unknown
	readonly minecraftRequired: boolean
}

export const errorModalsAtom = Atom.make<ErrorModals>({
	error: null,
	minecraftAuth: null,
	minecraftRequired: false,
}).pipe(Atom.keepAlive)

/** The root error modals' state: `reads: { errors: ErrorModalsKey }`, closed with `ErrorModalsKey.set`. */
export const ErrorModalsKey = UiAtom.share(errorModalsAtom, { name: 'ErrorModals' })

const errorCode = (error: unknown) =>
	typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
		? error.code
		: undefined

/** The modals after `showError`: a sign-in error opens the Minecraft modals, the rest the error modal. */
export function applyShowError(modals: ErrorModals, shown: ShownError): ErrorModals {
	const code = errorCode(shown.error)
	if (code === 'not_logged_in') return { ...modals, minecraftRequired: true }
	if (code?.startsWith('minecraft_auth_')) return { ...modals, minecraftAuth: shown.error }
	return { ...modals, error: shown }
}

/**
 * Shows an error in the root's modals: `useError().showError(error, context, closable, source)`.
 * Fire and forget: `$.run(showError(error, context))`.
 */
export class ShowError extends Command.Service<ShowError>()('app/ShowError', {
	args: {
		error: Schema.Unknown,
		context: Schema.Unknown,
		closable: Schema.Boolean,
		source: Schema.Unknown,
	},
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			AtomRegistry.AtomRegistry,
			(registry) => (shown) =>
				Effect.sync(() =>
					registry.set(errorModalsAtom, applyShowError(registry.get(errorModalsAtom), shown)),
				),
		),
	)
}

export const showError = (
	error: unknown,
	context?: unknown,
	closable = true,
	source: unknown = null,
) => ShowError.make({ error, context, closable, source })

/** `showError`, logging the error too. */
export const handleSevereError = (error: unknown, context?: unknown) => {
	console.error(error)
	return showError(error, context)
}
