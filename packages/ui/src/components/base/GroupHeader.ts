import ArrowDownIcon from '@modrinth/assets/icons/arrow-down.svg?view'
import ArrowUpIcon from '@modrinth/assets/icons/arrow-up.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import type { Icon } from '../../icons/Icon.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages, groupingMessages } from '../../utils/common-messages.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { IconButton } from './buttons/IconButton.ts'
import { InlineEditableText, Validate } from './InlineEditableText.ts'
import { TagItem } from './TagItem.ts'

const messages = defineMessages({
	rename: { id: 'content.groups.rename', defaultMessage: 'Rename group' },
	editName: { id: 'app.screenshots.group.edit', defaultMessage: 'Edit group name' },
})

export const GroupHeaderEvents = UiSchema.TaggedEnum({
	Toggled: {},
	Renamed: { name: Schema.String },
	/** `validate` refused the name, which stays in the field. */
	RefusedName: { name: Schema.String },
	/** Renaming began or ended, so the owner of `renaming` can turn it back off. */
	Renaming: { renaming: Schema.Boolean },
	MovedUp: {},
	MovedDown: {},
	/** Delete was pressed. `shift` is for skipping the question first. */
	RequestedDelete: { shift: Schema.Boolean },
})

const Message = UiSchema.TaggedEnum({
	PressedTarget: {},
	ClickedToggle: {},
	SetEditing: { editing: Schema.Boolean },
	ChangedName: { name: Schema.String },
	RefusedName: { name: Schema.String },
	ClickedMove: { up: Schema.Boolean },
	ClickedDelete: { shift: Schema.Boolean },
})

const notBlank = (name: string) => name.trim() !== ''

/**
 * The row above a group of items: a chevron that folds it, its name and count. An `editable` group
 * is renamed by its name, and gets buttons to move, rename and delete it while hovered, with the
 * `actions` slot between the last two. The owner keeps the name, the order and `collapsed`. Above
 * cards, `foldByName` makes it Modrinth's `CollapsibleGroupHeader`.
 */
export const GroupHeader = Html.component({
	name: 'GroupHeader',
	props: Schema.Struct({
		name: Schema.String,
		count: Schema.Number,
		collapsed: Schema.Boolean,
		editable: Schema.optional(Schema.Boolean),
		/** Starts renaming when it turns true, such as for a group just made. */
		renaming: Schema.optional(Schema.Boolean),
		maxNameLength: Schema.optional(Schema.Number),
		/** Whether a new name will do. Without it, any but a blank one does. */
		validate: Schema.optional(Validate),
		/** Groups with no order of their own leave both out, which takes the move buttons away. */
		canMoveUp: Schema.optional(Schema.Boolean),
		canMoveDown: Schema.optional(Schema.Boolean),
		disabled: Schema.optional(Schema.Boolean),
		/** The name folds the group in place of renaming it, for a header above cards. */
		foldByName: Schema.optional(Schema.Boolean),
		/** `icon-button` puts the chevron in a round button. */
		toggleVariant: Schema.optional(Schema.Literals(['plain', 'icon-button'])),
		/** The group can't be folded now, such as during a search. */
		toggleDisabled: Schema.optional(Schema.Boolean),
	}),
	// `ending`: the press that is about to click the header also ends the renaming.
	model: Schema.Struct({ editing: Schema.Boolean, ending: Schema.Boolean }),
	message: Message,
	events: GroupHeaderEvents,
	slots: ['actions'],
	reads: { intl: I18n },
}).make({
	init: () => ({ editing: false, ending: false }),
	update: {
		PressedTarget: ($) => $.evolve({ ending: $.model.editing }),
		ClickedToggle: ($) =>
			$.model.ending
				? $.evolve({ ending: false })
				: $.props.toggleDisabled === true
					? $.model
					: $.emit(GroupHeaderEvents.Toggled()),
		SetEditing: ($, { editing }) =>
			editing === $.model.editing
				? $.model
				: $.evolve({ editing }).emit(GroupHeaderEvents.Renaming({ renaming: editing })),
		ChangedName: ($, { name }) => $.emit(GroupHeaderEvents.Renamed({ name })),
		RefusedName: ($, { name }) => $.emit(GroupHeaderEvents.RefusedName({ name })),
		ClickedMove: ($, { up }) =>
			$.emit(up ? GroupHeaderEvents.MovedUp() : GroupHeaderEvents.MovedDown()),
		ClickedDelete: ($, { shift }) => $.emit(GroupHeaderEvents.RequestedDelete({ shift })),
	},
	subscriptions: ({ props }) => [
		props.editable === true &&
			props.renaming === true &&
			Subscription.make('renaming', true, () => Stream.make(Message.SetEditing({ editing: true }))),
	],
	view: (h, model) => {
		const {
			name,
			count,
			collapsed,
			editable = false,
			disabled = false,
			foldByName = false,
			toggleVariant = 'plain',
			toggleDisabled = false,
		} = h.props
		const cursor = toggleDisabled || model.editing ? 'cursor-default' : 'cursor-pointer'
		const { formatMessage } = h.reads.intl
		const action = (label: string, icon: Icon, off: boolean, shown = true) => {
			const button = IconButton(h, { label, type: 'quiet', size: 'sm', disabled: disabled || off })
			return {
				button: button.children(icon(h).attr('aria-hidden', 'true')),
				draw: (trigger: typeof button) => shown && Tooltip(h, { key: label, text: label, trigger }),
			}
		}
		const movable = h.props.canMoveUp !== undefined || h.props.canMoveDown !== undefined
		const up = action(
			formatMessage(groupingMessages.moveGroupUp),
			ArrowUpIcon,
			h.props.canMoveUp !== true,
			movable,
		)
		const down = action(
			formatMessage(groupingMessages.moveGroupDown),
			ArrowDownIcon,
			h.props.canMoveDown !== true,
			movable,
		)
		const rename = action(
			formatMessage(foldByName ? messages.editName : messages.rename),
			EditIcon,
			false,
		)
		const remove = action(formatMessage(groupingMessages.deleteGroup), TrashIcon, false)

		const toggleLabel = formatMessage(
			collapsed ? groupingMessages.expandGroup : groupingMessages.collapseGroup,
		)
		const expanded = collapsed ? 'false' : 'true'
		const chevron = DropdownIcon(h)
			.class(
				foldByName
					? 'text-secondary transition-all duration-300 group-hover/open-target:text-primary'
					: 'size-5 transition-transform duration-200',
				!collapsed && 'rotate-180',
			)
			.attr('aria-hidden', 'true')
		const toggle =
			toggleVariant === 'icon-button'
				? IconButton(h, { label: toggleLabel, type: 'quiet', size: 'xs', interaction: 'none' })
						.class('shrink-0', cursor)
						.attr('aria-expanded', expanded)
						.on('click', Message.ClickedToggle())
						.children(chevron)
				: h.button
						.attrs({ type: 'button', 'aria-expanded': expanded, 'aria-label': toggleLabel })
						.class(
							'flex shrink-0 cursor-pointer items-center border-0 bg-transparent p-0',
							!foldByName && 'text-secondary transition-colors hover:text-primary',
						)
						.on('click', Message.ClickedToggle())
						.children(foldByName ? chevron.class('size-5 shrink-0') : chevron)
		const title = editable
			? InlineEditableText(h, {
					props: {
						value: name,
						activationMode: 'manual',
						editing: model.editing,
						editLabel: formatMessage(commonMessages.renameButton),
						maxLength: h.props.maxNameLength,
						maxWidth: '24rem',
						validate: h.props.validate ?? notBlank,
						class: foldByName
							? '!h-10 select-none text-base !font-semibold text-primary group-hover/open-target:text-contrast'
							: 'cursor-text select-none text-base !font-semibold',
					},
					onEmit: {
						Input: () => undefined,
						Change: ({ value }) => Message.ChangedName({ name: value }),
						Invalid: ({ value }) => Message.RefusedName({ name: value }),
						Editing: ({ editing }) => Message.SetEditing({ editing }),
					},
				})
			: h.span
					.class(
						'truncate',
						foldByName &&
							'select-none text-base font-semibold text-primary group-hover/open-target:text-contrast',
					)
					.children(name)
		const tag =
			count > 0 &&
			TagItem(h)
				.class('shrink-0 !border-surface-3 !bg-surface-2', !foldByName && 'tabular-nums')
				.children(String(count))

		return h.div
			.class(
				'group/group-header flex h-full w-full min-w-0 items-center',
				foldByName ? 'gap-2' : 'gap-1.5',
			)
			.children(
				foldByName
					? [
							h.div
								.class('group/open-target flex min-w-0 items-center gap-2', cursor)
								.on('pointerdown', Message.PressedTarget())
								.on('keydown', Message.PressedTarget())
								.on('click', Message.ClickedToggle())
								.children(toggle, title, tag),
							h.div.class('min-w-0 flex-1'),
						]
					: [
							toggle,
							h.div
								.class(
									'flex min-w-0 items-center gap-1.5 font-semibold text-primary transition-colors group-hover/group-header:text-contrast',
								)
								.children(
									editable
										? h.div
												.class('flex min-w-0')
												.on('click', Message.SetEditing({ editing: true }))
												.children(title)
										: title,
									tag,
								),
							// The rest of the row folds the group too, for the pointer only.
							h.button
								.attrs({ type: 'button', tabindex: '-1', 'aria-hidden': 'true' })
								.class('h-full min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0')
								.on('click', Message.ClickedToggle()),
						],
				h.div
					.class(
						'flex shrink-0 items-center opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/group-header:opacity-100',
					)
					.children(
						editable && [
							up.draw(up.button.on('click', Message.ClickedMove({ up: true }))),
							down.draw(down.button.on('click', Message.ClickedMove({ up: false }))),
							rename.draw(rename.button.on('click', Message.SetEditing({ editing: true }))),
						],
						h.slots.actions,
						editable &&
							remove.draw(
								remove.button.on('click', ({ shift }) => Message.ClickedDelete({ shift })),
							),
					),
			)
	},
})
