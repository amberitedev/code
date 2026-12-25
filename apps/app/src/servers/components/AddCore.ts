import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Predicate from 'effect/Predicate'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { OTPField } from 'effect/ui/kit'

import './AddCore.css'

const CODE_LENGTH = 8

const Message = UiSchema.TaggedEnum({
	UpdatedCode: { code: Schema.String, pasted: Schema.Boolean },
	RefusedText: { text: Schema.String },
	SubmittedCode: {},
	FoundCore: { code: Schema.String, name: Schema.String },
	ClickedBack: {},
	ClickedApprove: {},
	Approved: {},
	Failed: { message: Schema.String },
	Hid: {},
})

export const AddCoreEvents = UiSchema.TaggedEnum({
	/** It closed, added or not. The parent sets `open` false. */
	Hide: {},
	/** A Core was added, sent just before `Hide`. */
	Added: {},
})

/** The words for a refused code, by the backend's error. */
const refusal = (error: unknown) => {
	if (!Predicate.hasProperty(error, '_tag'))
		return 'Could not reach Amberite. Check your connection.'
	switch (error._tag) {
		case 'WrongCode':
			return 'Code invalid. Please check your Core and try again.'
		case 'CodeExpired':
			return 'That code has expired. Use the new code shown on your Core.'
		case 'RateLimited':
			return 'Too many wrong codes. Wait a few minutes and try again.'
		case 'Forbidden':
			return 'That Core is already signed in to another account.'
		case 'InvalidCredentials':
			return 'Sign in to add a Core.'
		default:
			return 'Could not add the Core. Please try again.'
	}
}

const failed = Effect.catch((error: unknown) =>
	Effect.succeed(Message.Failed({ message: refusal(error) })),
)

export class LookUpCode extends Command.Service<LookUpCode>()('servers/LookUpCode', {
	args: { code: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ code }) =>
					backend.LookUpSignInCode({ code }).pipe(
						Effect.map(({ name }) => Message.FoundCore({ code, name })),
						failed,
					),
		),
	)
}

export class ApproveCode extends Command.Service<ApproveCode>()('servers/ApproveCode', {
	args: { code: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ code }) =>
					backend
						.ApproveSignInCode({ code })
						.pipe(
							Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
							Effect.as(Message.Approved()),
							failed,
						),
		),
	)
}

/** Letters and digits of a code as the Core shows it, `ABCD-1234`, without the dash. */
const characters = (typed: string) => typed.replace(/[^a-z0-9]/gi, '').toUpperCase()

/**
 * Pairs a Core with the account: the person types the code their Core shows, sees which machine
 * is asking, and approves it. The Core then signs in on its own. A `code` from an
 * `amberite://approve` link is looked up at once.
 */
export const AddCore = Html.component({
	name: 'AddCore',
	props: Schema.Struct({ open: Schema.Boolean, code: Schema.optional(Schema.String) }),
	model: Schema.Struct({
		code: Schema.String,
		// The code that was looked up and the Core behind it. Approving always sends this code.
		found: Schema.NullOr(Schema.Struct({ code: Schema.String, name: Schema.String })),
		error: Schema.String,
		// A paste too long for a code. The field still reports its first characters, which are dropped.
		overlong: Schema.Boolean,
	}),
	message: Message,
	events: AddCoreEvents,
})
	.make({
		init: ($) => {
			const code = characters($.props.code ?? '').slice(0, CODE_LENGTH)
			const step = $.set({ code, found: null, error: '', overlong: false })
			return code.length < CODE_LENGTH ? step : step.run(LookUpCode.make({ code }))
		},
		update: {
			UpdatedCode: ($, { code, pasted }) =>
				pasted && $.model.overlong
					? $.evolve({ overlong: false })
					: $.evolve({ code: characters(code), error: '', overlong: false }),
			RefusedText: ($, { text }) =>
				characters(text).length > CODE_LENGTH
					? $.evolve({
							error: `A Core code must contain exactly ${CODE_LENGTH} letters or numbers.`,
							overlong: true,
						})
					: $.model,
			SubmittedCode: ($) =>
				$.model.code.length < CODE_LENGTH
					? $.model
					: $.evolve({ error: '' }).run(LookUpCode.make({ code: $.model.code })),
			FoundCore: ($, found) => $.evolve({ found }),
			ClickedBack: ($) => $.evolve({ found: null, error: '' }),
			ClickedApprove: ($) =>
				$.model.found === null
					? $.model
					: $.evolve({ error: '' }).run(ApproveCode.make({ code: $.model.found.code })),
			Approved: ($) =>
				$.evolve({ code: '', found: null }).emit(AddCoreEvents.Added()).emit(AddCoreEvents.Hide()),
			Failed: ($, { message }) => $.evolve({ error: message }),
			Hid: ($) => $.evolve({ code: '', found: null, error: '' }).emit(AddCoreEvents.Hide()),
		},
		view: (h, model) => {
			const working = h.isRunning(LookUpCode) || h.isRunning(ApproveCode)
			const error = h.p
				.class('m-0 min-h-5 text-center text-sm text-red')
				.attr('role', model.error ? 'alert' : undefined)
				.children(model.error)
			return NewModal(h, {
				props: {
					open: h.props.open,
					header: 'Add Core',
					maxWidth: '800px',
					width: '100%',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body:
						model.found === null
							? h.div
									.key('code')
									.class('flex min-h-[26rem] flex-col gap-4')
									.children(
										h.p
											.class('m-0 text-center text-lg font-medium text-primary')
											.children('Enter the code shown by the Core you want to add.'),
										h.div.class('flex flex-1 flex-col items-center justify-center gap-4').children(
											OTPField(h, {
												key: 'code',
												props: {
													value: Redacted.make(model.code),
													length: CODE_LENGTH,
													validationType: 'alphanumeric',
													disabled: working,
												},
												onEmit: {
													Updated: ({ value, reason }) =>
														Message.UpdatedCode({
															code: Redacted.value(value),
															pasted: reason === 'input-paste',
														}),
													Rejected: ({ value }) =>
														Message.RefusedText({ text: Redacted.value(value) }),
													Completed: () => undefined,
												},
												view: (field) =>
													field
														.root(h.div)
														.class('flex items-center gap-3', model.error && 'core-code-refused')
														.children(
															Array.from({ length: CODE_LENGTH }, (_, index) => index).flatMap(
																(index) => [
																	index === CODE_LENGTH / 2 &&
																		h.span
																			.key('dash')
																			.class('text-5xl font-bold text-contrast')
																			.attr('aria-hidden', 'true')
																			.children('-'),
																	field
																		.input({ element: h.input.key(`${index}`), index })
																		.class(
																			'h-28 w-20 rounded-xl border border-solid border-button-bg bg-surface-4 text-center font-mono text-5xl font-bold text-contrast outline-none transition focus:border-brand focus:ring-4 focus:ring-brand-shadow',
																			working && 'cursor-not-allowed opacity-70',
																		)
																		.attrs({
																			'aria-label': `Code character ${index + 1}`,
																			autocapitalize: 'characters',
																			autofocus: index === 0 ? '' : undefined,
																		})
																		.on('keydown', ({ key }) =>
																			key === 'Enter' ? Message.SubmittedCode() : undefined,
																		),
																],
															),
														),
											}),
											error,
										),
										h.p
											.class('m-0 text-center text-sm text-secondary')
											.children(
												"Don't have a Core yet? ",
												h.a
													.class('font-medium text-brand hover:underline')
													.attr('href', 'https://github.com/amberitedev/code#readme')
													.attr('target', '_blank')
													.attr('rel', 'noopener noreferrer')
													.children('Learn how to set one up.'),
											),
									)
							: h.div
									.key('found')
									.class('flex min-h-[26rem] flex-col gap-4')
									.children(
										h.p
											.class('m-0 text-center text-lg font-medium text-primary')
											.children('Sign this Core in to your account?'),
										h.div
											.class('flex flex-1 flex-col items-center justify-center gap-2')
											.children(
												h.span.class('text-3xl font-bold text-contrast').children(model.found.name),
												h.p
													.class('m-0 mt-4 max-w-md text-center text-sm text-secondary')
													.children(
														'Only approve a code shown by a Core you set up yourself. The Core will be able to host servers under your account.',
													),
												error,
											),
									),
					actions:
						model.found === null
							? h.div
									.key('next')
									.class('flex justify-end')
									.children(
										Button(h, {
											type: 'colored',
											color: 'brand',
											disabled: working || model.code.length < CODE_LENGTH,
										})
											.on('click', Message.SubmittedCode())
											.children(working ? 'Checking' : 'Next', RightArrowIcon(h)),
									)
							: h.div
									.key('approve')
									.class('flex justify-between')
									.children(
										Button(h, { disabled: working })
											.on('click', Message.ClickedBack())
											.children('Back'),
										Button(h, { type: 'colored', color: 'brand', disabled: working })
											.on('click', Message.ClickedApprove())
											.children(working ? 'Approving' : 'Approve', RightArrowIcon(h)),
									),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(LookUpCode.layer, ApproveCode.layer)))
