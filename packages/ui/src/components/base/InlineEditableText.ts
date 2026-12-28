import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({
	StartedEditing: {},
	ChangedValue: { value: Schema.String },
	ChangedEditing: { editing: Schema.Boolean },
	Typed: { value: Schema.String },
	Applied: {},
	Cancelled: {},
	EnteredText: {},
	LeftText: {},
	EnteredIcon: {},
	LeftIcon: {},
	HidIcon: { timer: Schema.Number },
	Focused: {},
})

export const InlineEditableTextEvents = UiSchema.TaggedEnum({
	/** The new value, as the old `v-model` wrote it. */
	Input: { value: Schema.String },
	/** A changed value was submitted: the owner saves it, as the old `onChange` did. */
	Change: { value: Schema.String },
	/** `validate` refused the value, which stays in the field marked invalid. */
	Invalid: { value: Schema.String },
	/** Editing began or ended: the old exposed `isEditing`. */
	Editing: { editing: Schema.Boolean },
})

// Any two validators are equal, so an inline arrow doesn't count as a props change.
export const Validate = Schema.declare(
	(u: unknown): u is (value: string) => boolean => typeof u === 'function',
	{ toEquivalence: () => () => true },
)

const Input = Html.ref('InlineEditableTextInput', 'input')

const HideIconLater = Command.make(
	'InlineEditableTextHideIcon',
	{ args: { timer: Schema.Number } },
	({ timer }) => Effect.sleep('1 second').pipe(Effect.as(Message.HidIcon({ timer }))),
)

const focusInput = HtmlCommand.focus(Input, () => Message.Focused())
const selectInput = HtmlCommand.select(Input, () => Message.Focused())

/**
 * Text that turns into a field to rename it. `activationMode` picks what starts editing: the text,
 * an edit icon beside it, or only the owner, through `editing`. Enter or leaving the field submits,
 * Escape cancels. The owner keeps `value`, takes `Input`, and saves on `Change`; a value `validate`
 * refuses emits `Invalid` and stays in the field.
 */
export const InlineEditableText = Html.component({
	name: 'InlineEditableText',
	props: Schema.Struct({
		value: Schema.String,
		placeholder: Schema.optional(Schema.String),
		defaultValue: Schema.optional(Schema.String),
		maxWidth: Schema.optional(Schema.String),
		maxLength: Schema.optional(Schema.Number),
		editLabel: Schema.optional(Schema.String),
		activationMode: Schema.optional(Schema.Literals(['text', 'icon', 'manual'])),
		inputClass: Schema.optional(Schema.String),
		buttonClass: Schema.optional(Schema.String),
		iconTextClass: Schema.optional(Schema.String),
		validate: Schema.optional(Validate),
		/** Starts editing when it turns true. */
		editing: Schema.optional(Schema.Boolean),
		/** The root's classes, as the old `class` fell through to it. */
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		isEditing: Schema.Boolean,
		isInvalid: Schema.Boolean,
		draft: Schema.String,
		originalValue: Schema.String,
		isEditIconVisible: Schema.Boolean,
		timer: Schema.Number,
		hidePending: Schema.Boolean,
	}),
	message: Message,
	events: InlineEditableTextEvents,
}).make({
	init: ($) => ({
		isEditing: false,
		isInvalid: false,
		draft: $.props.value,
		originalValue: '',
		isEditIconVisible: false,
		timer: 0,
		hidePending: false,
	}),
	update: ($, message) => {
		const startEditing = () =>
			$.model.isEditing
				? $.model
				: $.evolve({
						hidePending: false,
						originalValue: $.props.value,
						draft: $.props.value,
						isInvalid: false,
						isEditing: true,
					})
						.run(focusInput, selectInput)
						.emit(InlineEditableTextEvents.Editing({ editing: true }))
		const stopEditing = (draft = $.model.draft) =>
			$.evolve({ isEditing: false, isInvalid: false, draft }).emit(
				InlineEditableTextEvents.Editing({ editing: false }),
			)
		return Message.match(message, {
			StartedEditing: startEditing,
			ChangedEditing: ({ editing }) => (editing ? startEditing() : $.model),
			ChangedValue: ({ value }) => ($.model.isEditing ? $.model : $.evolve({ draft: value })),
			Typed: ({ value }) => $.evolve({ draft: value }),
			Applied: () => {
				if (!$.model.isEditing) return $.model
				const next = ($.model.draft || ($.props.defaultValue ?? '')).trim()
				if (next === $.model.originalValue) {
					return next === $.props.value
						? stopEditing()
						: stopEditing().emit(InlineEditableTextEvents.Input({ value: next }))
				}
				if ($.props.validate && !$.props.validate(next)) {
					return $.evolve({ isInvalid: true })
						.run(focusInput)
						.emit(InlineEditableTextEvents.Invalid({ value: next }))
				}
				return stopEditing().emit(
					InlineEditableTextEvents.Input({ value: next }),
					InlineEditableTextEvents.Change({ value: next }),
				)
			},
			Cancelled: () => stopEditing($.model.originalValue),
			EnteredText: () => $.evolve({ isEditIconVisible: true }),
			LeftText: () => ($.model.hidePending ? $.model : $.evolve({ isEditIconVisible: false })),
			EnteredIcon: () => $.evolve({ hidePending: false, isEditIconVisible: true }),
			LeftIcon: () => {
				const timer = $.model.timer + 1
				return $.evolve({ timer, hidePending: true }).run(HideIconLater.make({ timer }))
			},
			HidIcon: ({ timer }) =>
				$.model.hidePending && timer === $.model.timer
					? $.evolve({ hidePending: false, isEditIconVisible: false })
					: $.model,
			Focused: () => $.model,
		})
	},
	subscriptions: ({ props }) => [
		Subscription.make('value', props.value, (value) =>
			Stream.make(Message.ChangedValue({ value })),
		),
		Subscription.make('editing', props.editing ?? false, (editing) =>
			Stream.make(Message.ChangedEditing({ editing })),
		),
	],
	view: (h, model) => {
		const {
			value,
			placeholder = '',
			defaultValue = '',
			maxWidth = '100%',
			maxLength,
			editLabel = 'Edit',
			activationMode = 'text',
		} = h.props
		const displayValue = value || defaultValue || placeholder
		const sizingValue = model.isEditing ? model.draft || placeholder || ' ' : displayValue || ' '
		const title = value || displayValue
		return h.div
			.attr('data-value', sizingValue)
			.class(
				'relative flex h-6 min-w-3 min-h-0 max-w-full flex-col justify-center border-b font-medium',
				...(model.isEditing
					? [
							'after:invisible after:block after:w-full after:whitespace-pre after:content-[attr(data-value)]',
							model.isInvalid ? 'border-red' : 'border-contrast',
						]
					: ['border-transparent']),
				h.props.class,
			)
			.style({ maxWidth })
			.children(
				model.isEditing
					? h.input
							.ref(Input)
							.value(model.draft)
							.attrs({
								type: 'text',
								'aria-invalid': model.isInvalid ? 'true' : 'false',
								'aria-label': editLabel,
								maxlength: maxLength === undefined ? undefined : String(maxLength),
								placeholder,
							})
							.class(
								'absolute inset-0 top-px w-full !h-full !min-h-0 min-w-0 truncate bg-transparent !p-0 text-inherit !border-b-2 border-0 !border-brand !border-solid !shadow-none [font:inherit] !outline-hidden',
								h.props.inputClass,
							)
							.on('input', ({ value }) => Message.Typed({ value }))
							.on('blur', Message.Applied())
							// Keeps a click in the field from reaching a parent's handler.
							.on('click', () => undefined)
							.on(
								'keydown',
								({ key }) =>
									key === 'Enter'
										? Message.Applied()
										: key === 'Escape'
											? Message.Cancelled()
											: undefined,
								{ preventDefault: true },
							)
					: activationMode === 'icon'
						? h.div
								.class('group/edit-icon flex min-w-0 max-w-full items-center')
								.on('pointerenter', Message.EnteredText())
								.on('pointerleave', Message.LeftText())
								.children(
									h.span
										.class('min-w-0 truncate', h.props.iconTextClass)
										.attr('title', title)
										.children(displayValue),
									h.span
										.class(
											'flex shrink-0 overflow-hidden transition-all duration-150',
											model.isEditIconVisible
												? 'max-w-6 translate-x-0 opacity-100'
												: 'max-w-0 translate-x-1 opacity-0',
										)
										.on('pointerenter', Message.EnteredIcon())
										.on('pointerleave', Message.LeftIcon())
										.children(
											h.button
												.attr('type', 'button')
												.class(
													'ml-1 flex size-5 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-secondary transition-colors hover:text-contrast focus-visible:text-contrast',
												)
												.attr('aria-label', `${editLabel}: ${displayValue}`)
												.on('click', Message.StartedEditing())
												.children(EditIcon(h).class('size-5').attr('aria-hidden', 'true')),
										),
								)
						: activationMode === 'text'
							? h.button
									.attr('type', 'button')
									.class(
										'flex w-full max-w-full items-center gap-2 truncate border-0 bg-transparent p-0 text-left text-inherit transition-colors hover:text-contrast focus-visible:text-contrast [font:inherit]',
										h.props.buttonClass,
									)
									.attr('aria-label', `${editLabel}: ${displayValue}`)
									.attr('title', title)
									.on('click', Message.StartedEditing())
									.children(h.span.class('min-w-0 truncate').children(displayValue))
							: h.span.class('min-w-0 truncate').attr('title', title).children(displayValue),
			)
	},
})
