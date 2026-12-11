import { Effect } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

/** Where a question stands. Plain data, so the modal that answers it reads it as a shared value. */
export type Asked<Request, Answer> =
	| { readonly _tag: 'Idle' }
	| { readonly _tag: 'Asking'; readonly id: number; readonly request: Request }
	| { readonly _tag: 'Answered'; readonly id: number; readonly answer: Answer }

/**
 * A question the App root answers with a modal, where the old App called a method on a root
 * modal's ref (`serverEulaModal.ask(url)`). The asking `Command.Service`'s layer is built from
 * `asker`, and its Command waits for the answer. The modal lists `Key` in `reads`, shows while it
 * is `Asking`, and runs `answer`. A new question dismisses an open one with `dismissed`, and an
 * asker that leaves (its Command interrupted) takes the question back, which closes the modal.
 *
 * ```ts
 * export const serverEula = makeQuestion<string, boolean>('ServerEula', false)
 *
 * export class AskServerEula extends Command.Service<AskServerEula>()('ui/AskServerEula', {
 *   args: { url: Schema.String },
 *   success: Schema.Boolean,
 * }) {
 *   static readonly layer = this.toLayer(Effect.map(serverEula.asker, (ask) => ({ url }) => ask(url)))
 * }
 *
 * // caller: $.run(AskServerEula.make({ url }).pipe(Command.map((accepted) => Msg.AnsweredEula({ accepted }))))
 * // modal:  reads: { eula: serverEula.Key }, then on accept $.run(serverEula.answer($.reads.eula, true))
 * ```
 */
export const makeQuestion = <Request, Answer, const Name extends string = string>(
	name: Name,
	dismissed: Answer,
) => {
	const idle: Asked<Request, Answer> = { _tag: 'Idle' }
	const atom = Atom.make<Asked<Request, Answer>>(idle).pipe(Atom.keepAlive)
	const Key = UiAtom.share(atom, { name })
	let asked = 0

	const ask = (registry: AtomRegistry.AtomRegistry, request: Request) =>
		Effect.suspend(() => {
			const id = ++asked
			registry.set(atom, { _tag: 'Asking', id, request })
			return Effect.callback<Answer>((resume) =>
				Effect.sync(
					registry.subscribe(
						atom,
						(state) => {
							if (state._tag === 'Answered' && state.id === id) resume(Effect.succeed(state.answer))
							else if (state._tag === 'Asking' && state.id !== id) resume(Effect.succeed(dismissed))
						},
						{ immediate: true },
					),
				),
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						const state = registry.get(atom)
						if (state._tag !== 'Idle' && state.id === id) registry.set(atom, idle)
					}),
				),
			)
		})

	return {
		Key,
		/** Asks in the window's registry and waits for the answer. */
		asker: Effect.map(
			AtomRegistry.AtomRegistry,
			(registry) => (request: Request) => ask(registry, request),
		),
		/** The modal's answer to the question it shows, or nothing when it is no longer open. */
		answer: (state: Asked<Request, Answer>, answer: Answer) =>
			Key.set(state._tag === 'Asking' ? { _tag: 'Answered', id: state.id, answer } : state),
	}
}
