import { InviteLink } from '@amberite/contracts/backend'
import { Server } from '@amberite/contracts/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { EditPlayerLink, LINK_SECONDS } from '../players.ts'

const messages = defineMessages({
	title: { id: 'servers.play.link.title', defaultMessage: 'Edit invite link' },
	expiry: { id: 'servers.play.link.expiry', defaultMessage: 'Expiry date' },
	maxUses: { id: 'servers.play.link.max-uses', defaultMessage: 'Maximum uses' },
	hours: {
		id: 'servers.play.link.in-hours',
		defaultMessage: 'In {count, plural, one {# hour} other {# hours}}',
	},
	days: {
		id: 'servers.play.link.in-days',
		defaultMessage: 'In {count, plural, one {# day} other {# days}}',
	},
	custom: { id: 'servers.play.link.custom', defaultMessage: 'Custom: {date}' },
	save: { id: 'servers.play.link.save', defaultMessage: 'Save' },
	failed: { id: 'servers.play.link.failed', defaultMessage: 'Failed to update invite link' },
})

const HOUR = 60 * 60
const PRESETS = [HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 3 * 24 * HOUR, LINK_SECONDS]
const MATCH_SECONDS = 2 * 60

/** The seconds until `expiration`, as the preset it is close to, and an hour at least. */
export const secondsLeft = (expiration: string, now: number) => {
	const left = Math.min(LINK_SECONDS, Math.max(HOUR, (Date.parse(expiration) - now) / 1000))
	return PRESETS.find((preset) => Math.abs(preset - left) <= MATCH_SECONDS) ?? Math.floor(left)
}

const Message = UiSchema.TaggedEnum({
	PickedExpiry: { seconds: Schema.Number },
	ChangedMaxUses: { maxUses: Schema.NullOr(Schema.Number) },
	ClickedSave: {},
	Saved: {},
	FailedSave: { reason: Schema.String },
	Hid: {},
})

const InviteLinkEditorEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * How long a server's invite link lasts and how many people it lets in. Saving makes a new link.
 * The parent draws it while it is wanted and drops it on `Closed`.
 */
export const InviteLinkEditor = Html.component({
	name: 'InviteLinkEditor',
	props: Schema.Struct({
		coreId: Schema.String,
		server: Server,
		link: InviteLink,
		/** How many more people the server can take. */
		limit: Schema.Number,
	}),
	model: Schema.Struct({
		/** The time left as it opened, which stays a choice. */
		opened: Schema.Number,
		seconds: Schema.Number,
		maxUses: Schema.NullOr(Schema.Number),
		closing: Schema.Boolean,
	}),
	message: Message,
	events: InviteLinkEditorEvents,
	reads: { intl: I18n },
})
	.make({
		init: ({ props: { link, limit } }) => {
			const opened = secondsLeft(link.expiration, DateTime.toEpochMillis(DateTime.nowUnsafe()))
			return {
				opened,
				seconds: opened,
				maxUses: Math.min(link.maxUses === 0 ? limit : link.maxUses, limit),
				closing: false,
			}
		},
		update: {
			PickedExpiry: ($, { seconds }) => $.evolve({ seconds }),
			ChangedMaxUses: ($, { maxUses }) => $.evolve({ maxUses }),
			ClickedSave: ($) => {
				const { coreId, server, link } = $.props
				const { maxUses, seconds } = $.model
				return maxUses === null
					? $.model
					: $.run(
							EditPlayerLink.make({
								coreId,
								server,
								replaces: link.id,
								maxAge: seconds,
								maxUses,
							}).pipe(
								Command.match({
									onSuccess: () => Message.Saved(),
									onFailure: ({ reason }) => Message.FailedSave({ reason }),
								}),
							),
						)
			},
			Saved: ($) => $.evolve({ closing: true }).emit(InviteLinkEditorEvents.Closed()),
			FailedSave: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
			Hid: ($) => $.evolve({ closing: true }).emit(InviteLinkEditorEvents.Closed()),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { link, limit } = h.props
			const saving = h.isRunning(EditPlayerLink)
			const { opened, maxUses } = model
			const label = (seconds: number) =>
				seconds < 24 * HOUR
					? t(messages.hours, { count: seconds / HOUR })
					: t(messages.days, { count: seconds / (24 * HOUR) })
			const kept = PRESETS.includes(opened)
				? []
				: [
						{
							value: opened,
							label: t(messages.custom, {
								date: useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })(
									link.expiration,
								),
							}),
						},
					]
			const valid =
				maxUses !== null && Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= limit
			return NewModal(h, {
				props: {
					open: !model.closing,
					header: t(messages.title),
					width: '420px',
					maxWidth: '420px',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.expiry)),
							Combobox(h, {
								key: 'expiry',
								label: t(messages.expiry),
								options: [...PRESETS.map((value) => ({ value, label: label(value) })), ...kept],
								value: model.seconds,
								onSelect: (seconds) => Message.PickedExpiry({ seconds }),
							}),
						),
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.maxUses)),
							Input(h, {
								key: 'max-uses',
								type: 'number',
								value: maxUses ?? undefined,
								min: 1,
								max: limit,
								step: 1,
								clamp: true,
								disabled: saving || limit === 0,
								inputAttrs: { 'aria-label': t(messages.maxUses) },
								onInput: (value) =>
									Message.ChangedMaxUses({ maxUses: typeof value === 'number' ? value : null }),
							}),
						),
					),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h, { disabled: saving })
							.on('click', Message.Hid())
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							loading: saving,
							disabled: !valid,
						})
							.on('click', Message.ClickedSave())
							.children(SaveIcon(h).attr('aria-hidden', 'true'), t(messages.save)),
					),
				},
			})
		},
	})
	.pipe(Component.provide(EditPlayerLink.layer))
