import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { useFormatDateTime } from '../../../composables/format-date-time.ts'
import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { commonMessages } from '../../../utils/common-messages.ts'
import { Button } from '../../base/buttons/Button.ts'
import { ButtonFrame } from '../../base/buttons/ButtonFrame.ts'
import { DateTimePicker } from '../../base/inputs/DateTimePicker.ts'
import { Input } from '../../base/inputs/Input.ts'
import { NewModal } from '../../modal/NewModal.ts'

const messages = defineMessages({
	title: {
		id: 'sharing.invite-players-modal.edit-invite-link-title',
		defaultMessage: 'Edit invite link',
	},
	expiryLabel: { id: 'sharing.invite-players-modal.expiry-label', defaultMessage: 'Expiry date' },
	maxUsesLabel: {
		id: 'sharing.invite-players-modal.max-uses-label',
		defaultMessage: 'Maximum uses',
	},
	inOneHour: {
		id: 'sharing.invite-players-modal.expiry-in-one-hour',
		defaultMessage: 'In 1 hour',
	},
	inSixHours: {
		id: 'sharing.invite-players-modal.expiry-in-six-hours',
		defaultMessage: 'In 6 hours',
	},
	inTwelveHours: {
		id: 'sharing.invite-players-modal.expiry-in-twelve-hours',
		defaultMessage: 'In 12 hours',
	},
	inOneDay: { id: 'sharing.invite-players-modal.expiry-in-one-day', defaultMessage: 'In 1 day' },
	inThreeDays: {
		id: 'sharing.invite-players-modal.expiry-in-three-days',
		defaultMessage: 'In 3 days',
	},
	inSevenDays: {
		id: 'sharing.invite-players-modal.expiry-in-seven-days',
		defaultMessage: 'In 7 days',
	},
	customExpiry: { id: 'sharing.invite-players-modal.custom-expiry', defaultMessage: 'Custom...' },
	customExpiryValue: {
		id: 'sharing.invite-players-modal.custom-expiry-value',
		defaultMessage: 'Custom: {date}',
	},
	apply: { id: 'sharing.invite-players-modal.apply-button', defaultMessage: 'Apply' },
	save: { id: 'sharing.invite-players-modal.save-button', defaultMessage: 'Save' },
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const PRESETS = [
	{ duration: HOUR, label: messages.inOneHour },
	{ duration: 6 * HOUR, label: messages.inSixHours },
	{ duration: 12 * HOUR, label: messages.inTwelveHours },
	{ duration: 24 * HOUR, label: messages.inOneDay },
	{ duration: 3 * 24 * HOUR, label: messages.inThreeDays },
	{ duration: 7 * 24 * HOUR, label: messages.inSevenDays },
]
const LONGEST = 7 * 24 * HOUR
/** How far from a preset a link's own expiry still reads as that preset. */
const PRESET_TOLERANCE = 2 * MINUTE

/** When a link stops working: a time from now, or a moment of its own. */
const Expiry = Schema.TaggedUnion({
	Preset: { duration: Schema.Number },
	Custom: { at: Schema.Number },
})

/** The soonest and latest expiry offered, on whole minutes. */
const boundsOf = (now: number) => ({
	min: Math.ceil((now + HOUR) / MINUTE) * MINUTE,
	max: Math.floor((now + LONGEST) / MINUTE) * MINUTE,
})

/** A link's expiry as the editor opens on it. */
const expiryOf = (expiresAt: number, now: number): typeof Expiry.Type => {
	const preset = PRESETS.find(
		({ duration }) => Math.abs(expiresAt - now - duration) <= PRESET_TOLERANCE,
	)
	if (preset !== undefined) return { _tag: 'Preset', duration: preset.duration }
	const { min, max } = boundsOf(now)
	return { _tag: 'Custom', at: Math.min(max, Math.max(min, expiresAt)) }
}

const Message = UiSchema.TaggedEnum({
	ChangedOpen: { open: Schema.Boolean },
	PickedPreset: { duration: Schema.Number },
	OpenedCustom: {},
	CancelledCustom: {},
	ChangedCustom: { at: Schema.Number },
	AppliedCustom: {},
	ChangedMaxUses: { maxUses: Schema.NullOr(Schema.Number) },
	ClickedSave: {},
	Hid: {},
})

const InviteLinkEditorEvents = UiSchema.TaggedEnum({
	Saved: { maxAgeSeconds: Schema.Number, maxUses: Schema.Number },
	Closed: {},
})

/**
 * How long an invite link lasts and how many people it lets in. The parent makes the new link on
 * `Saved`, with `saving` while it does, and stops drawing this once it has one.
 */
export const InviteLinkEditor = Html.component({
	name: 'InviteLinkEditor',
	props: Schema.Struct({
		/** When the link that is edited expires, in milliseconds. */
		expiresAt: Schema.Number,
		maxUses: Schema.Number,
		/** How many more people there is room for. */
		maxUsesLimit: Schema.Number,
		saving: Schema.Boolean,
	}),
	model: Schema.Struct({
		openedAt: Schema.Number,
		expiry: Expiry,
		/** The expiry list is open. */
		open: Schema.Boolean,
		/** The moment picked in the calendar that takes the list's place, until it is applied. */
		custom: Schema.NullOr(Schema.Number),
		maxUses: Schema.NullOr(Schema.Number),
	}),
	message: Message,
	events: InviteLinkEditorEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: ({ props }) => {
		const openedAt = DateTime.toEpochMillis(DateTime.nowUnsafe())
		return {
			openedAt,
			expiry: expiryOf(props.expiresAt, openedAt),
			open: false,
			custom: null,
			maxUses: Math.min(props.maxUses, props.maxUsesLimit),
		}
	},
	update: {
		ChangedOpen: ($, { open }) => $.evolve({ open, custom: null }),
		PickedPreset: ($, { duration }) =>
			$.evolve({ expiry: { _tag: 'Preset', duration }, open: false }),
		OpenedCustom: ($) => {
			const { expiry, openedAt } = $.model
			const { min, max } = boundsOf(openedAt)
			const at = expiry._tag === 'Custom' ? expiry.at : openedAt + expiry.duration
			return $.evolve({ custom: Math.min(max, Math.max(min, at)) })
		},
		CancelledCustom: ($) => $.evolve({ custom: null }),
		ChangedCustom: ($, { at }) => $.evolve({ custom: at }),
		AppliedCustom: ($) =>
			$.model.custom === null
				? $.model
				: $.evolve({
						expiry: { _tag: 'Custom', at: $.model.custom },
						open: false,
						custom: null,
					}),
		ChangedMaxUses: ($, { maxUses }) => $.evolve({ maxUses }),
		ClickedSave: ($) => {
			const { expiry, maxUses, openedAt } = $.model
			if (maxUses === null) return $.model
			const age = expiry._tag === 'Custom' ? expiry.at - openedAt : expiry.duration
			return $.emit(
				InviteLinkEditorEvents.Saved({ maxAgeSeconds: Math.floor(age / 1000), maxUses }),
			)
		},
		Hid: ($) => $.emit(InviteLinkEditorEvents.Closed()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const formatDate = useFormatDateTime(h.reads.intl, { dateStyle: 'medium', timeStyle: 'short' })
		const { maxUsesLimit, saving } = h.props
		const { custom, expiry, maxUses } = model
		const { min, max } = boundsOf(model.openedAt)
		const preset =
			expiry._tag === 'Preset'
				? PRESETS.find(({ duration }) => duration === expiry.duration)
				: undefined
		const valid =
			maxUses !== null && Number.isInteger(maxUses) && maxUses > 0 && maxUses <= maxUsesLimit

		const list = h.div
			.key('list')
			.class(
				'flex flex-col overflow-hidden rounded-lg border border-solid border-(--color-divider-dark) bg-surface-4 shadow-(--shadow-floating)',
			)
			.children(
				h.div
					.attrs({ role: 'listbox', 'aria-label': t(messages.expiryLabel) })
					.class('flex max-h-[300px] flex-col overflow-y-auto')
					.children(
						PRESETS.map((option) => {
							const selected = option === preset
							return h.button
								.key(String(option.duration))
								.attrs({
									type: 'button',
									role: 'option',
									'aria-selected': selected ? 'true' : 'false',
								})
								.class(
									'flex cursor-pointer items-center justify-between gap-2.5 border-0 px-4 py-3 text-left text-base leading-tight outline-none transition-all duration-150',
									selected
										? 'bg-button-bgSelected font-semibold text-contrast'
										: 'bg-surface-4 font-medium text-primary hover:brightness-115 focus-visible:brightness-115',
								)
								.on('click', Message.PickedPreset({ duration: option.duration }))
								.children(
									t(option.label),
									selected &&
										CheckIcon(h)
											.attr('aria-hidden', 'true')
											.class('size-4 shrink-0 text-(--color-selected-icon)'),
								)
						}),
					),
				h.button
					.attr('type', 'button')
					.class(
						'flex w-full cursor-pointer items-center border-0 border-t border-solid border-surface-5 bg-transparent px-4 py-3 text-left text-base font-semibold leading-tight text-primary transition-colors hover:bg-surface-5',
					)
					.on('click', Message.OpenedCustom())
					.children(t(messages.customExpiry)),
			)

		const calendar = (at: number) =>
			h.div
				.key('calendar')
				.class(
					'flex flex-col rounded-2xl border border-solid border-surface-5 bg-surface-3 p-1 shadow-(--shadow-floating)',
				)
				.children(
					DateTimePicker(h, {
						key: 'custom',
						props: { value: at, min, max },
						onEmit: { Changed: ({ value }) => Message.ChangedCustom({ at: value }) },
					}),
					h.div.class('flex justify-end gap-2 p-3 pt-1').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.CancelledCustom())
							.children(t(commonMessages.cancelButton)),
						Button(h, { type: 'colored', color: 'brand', disabled: at < min || at > max })
							.on('click', Message.AppliedCustom())
							.children(t(messages.apply)),
					),
				)

		const expiryPicker = Popover(h, {
			key: 'expiry',
			props: {
				open: model.open,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
				collisionAvoidance: { fallbackAxisSide: 'none' },
			},
			onEmit: {
				RequestedOpen: () => Message.ChangedOpen({ open: true }),
				RequestedClose: () => Message.ChangedOpen({ open: false }),
				Settled: () => undefined,
			},
			view: (popover) =>
				h.div.class('contents').children(
					ButtonFrame(popover.trigger({ element: h.button.attr('type', 'button') }))
						.attr('aria-label', t(messages.expiryLabel))
						.disabled(saving)
						.class('w-full !justify-between overflow-hidden text-left')
						.children(
							h.span
								.class('min-w-0 truncate font-medium leading-tight text-inherit')
								.children(
									preset !== undefined
										? t(preset.label)
										: expiry._tag === 'Custom' &&
												t(messages.customExpiryValue, { date: formatDate(expiry.at) }),
								),
							ChevronLeftIcon(h).class(
								'size-5 shrink-0 transition-transform duration-150',
								model.open ? '[transform:rotate(90deg)]' : '[transform:rotate(-90deg)]',
							),
						),
					popover
						.portal(h.div)
						?.children(
							popover
								.positioner(h.div.key('positioner').class('z-[9999]'))
								.children(
									popover
										.popup(
											h.div.class(
												'floating-expand outline-none',
												custom === null && 'w-[var(--anchor-width)]',
											),
										)
										.children(custom === null ? list : calendar(custom)),
								),
						),
				),
		})

		return NewModal(h, {
			props: {
				open: true,
				header: t(messages.title),
				width: '420px',
				maxWidth: '420px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					h.div
						.class('flex flex-col gap-2')
						.children(
							h.span.class('font-semibold text-contrast').children(t(messages.expiryLabel)),
							expiryPicker,
						),
					h.div.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(t(messages.maxUsesLabel)),
						Input(h, {
							key: 'max-uses',
							type: 'number',
							value: maxUses ?? undefined,
							min: 1,
							max: maxUsesLimit,
							step: 1,
							clamp: true,
							disabled: saving || maxUsesLimit === 0,
							inputAttrs: { 'aria-label': t(messages.maxUsesLabel) },
							onInput: (value) =>
								Message.ChangedMaxUses({ maxUses: typeof value === 'number' ? value : null }),
						}),
					),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, { disabled: saving })
						.on('click', Message.Hid())
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'brand', disabled: saving || !valid })
						.on('click', Message.ClickedSave())
						.children(SaveIcon(h).attr('aria-hidden', 'true'), t(messages.save)),
				),
			},
		})
	},
})
