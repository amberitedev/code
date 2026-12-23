import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'

import { followValue } from '../utils/follow-value.ts'

/** What an `AceEditorMount` reports. */
export const AceEditorEvent = UiSchema.TaggedEnum({
	Changed: { value: Schema.String },
	/** Ctrl+S, Ctrl+F and Ctrl+H, which the owner answers. */
	Save: {},
	Find: {},
	Replace: {},
})
export type AceEditorEvent = typeof AceEditorEvent.Type

/** One step through the matches of `query`. A new `id` runs it. */
export const AceSearchStep = Schema.Struct({
	id: Schema.Int,
	kind: Schema.Literals(['next', 'previous', 'replace', 'replaceAll']),
	/** What a match is replaced with. */
	text: Schema.String,
})
export type AceSearchStep = typeof AceSearchStep.Type

const SEARCH = { wrap: true, caseSensitive: false }

const loadAce = Effect.promise(async () => {
	const { default: ace } = await import('../utils/ace-core.ts')
	await Promise.all([import('../utils/ace-theme.ts'), import('../utils/ace-mode-log.ts')])
	return ace
})

/**
 * `AceEditor`: a code editor in the element, for as long as the element lives. `query` is what to
 * search for, null while no search is open; closing a search puts the caret back in the text.
 */
export const AceEditorMount = Mount.makeStream(
	'AceEditor',
	{
		args: {
			value: Schema.String,
			/** An ace mode, as `getEditorLanguage` answers. */
			lang: Schema.String,
			readOnly: Schema.Boolean,
			query: Schema.NullOr(Schema.String),
			step: Schema.NullOr(AceSearchStep),
		},
	},
	(container: HTMLElement, args, changes) =>
		Stream.callback<AceEditorEvent>((queue) =>
			Effect.gen(function* () {
				const report = (event: AceEditorEvent) => Queue.offerUnsafe(queue, event)
				const ace = yield* loadAce
				const editor = yield* Effect.acquireRelease(
					Effect.sync(() =>
						ace.edit(container, {
							value: args.value,
							mode: `ace/mode/${args.lang}`,
							theme: 'ace/theme/modrinth',
							readOnly: args.readOnly,
							printMargin: false,
							useWorker: false,
						}),
					),
					(editor) => Effect.sync(() => editor.destroy()),
				)
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						const resizes = new ResizeObserver(() => editor.resize())
						resizes.observe(container)
						return resizes
					}),
					(resizes) => Effect.sync(() => resizes.disconnect()),
				)

				const value = followValue(args.value)
				let setting = false
				editor.on('change', () => {
					if (setting) return
					const typed = editor.getValue()
					value.report(typed)
					report(AceEditorEvent.Changed({ value: typed }))
				})
				editor.commands.addCommand({
					name: 'save',
					bindKey: { win: 'Ctrl-S', mac: 'Command-S' },
					exec: () => report(AceEditorEvent.Save()),
				})
				editor.commands.addCommand({
					name: 'find',
					bindKey: { win: 'Ctrl-F', mac: 'Command-F' },
					exec: () => report(AceEditorEvent.Find()),
				})
				editor.commands.addCommand({
					name: 'replace',
					bindKey: { win: 'Ctrl-H', mac: 'Command-Option-F' },
					exec: () => report(AceEditorEvent.Replace()),
				})

				let shown = args
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						if (value.follow(next.value) && next.value !== editor.getValue()) {
							setting = true
							editor.setValue(next.value, 1)
							setting = false
						}
						if (next.lang !== shown.lang) editor.setOption('mode', `ace/mode/${next.lang}`)
						if (next.readOnly !== shown.readOnly) editor.setReadOnly(next.readOnly)
						if (next.query !== shown.query) {
							editor.find(next.query ?? '', SEARCH)
							if (next.query === null) editor.focus()
						}
						if (next.step !== null && next.step.id !== shown.step?.id) {
							const { kind, text } = next.step
							if (kind === 'next') editor.findNext()
							else if (kind === 'previous') editor.findPrevious()
							else if (kind === 'replace') editor.replace(text)
							else {
								editor.replaceAll(text)
								editor.find(next.query ?? '', SEARCH)
							}
						}
						shown = next
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)
