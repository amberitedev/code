import type { Instance } from '@amberite/contracts/engine'
import type { InstanceGroups } from '@amberite/contracts/playing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { Html, HtmlCommand } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { MAX_GROUP_NAME_LENGTH, UNGROUPED } from '../library.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { messages } from '../libraryText.ts'

/** The dialog that makes a group, or picks the instances of one. */
export const GroupEditor = Schema.Struct({
	/** False while it hides, still drawn as it was. */
	open: Schema.Boolean,
	/** The group to fill, or null to make one. */
	groupId: Schema.NullOr(Schema.String),
	name: Schema.String,
	search: Schema.String,
	/** The ids of the instances in it. */
	members: Schema.Array(Schema.String),
})

const NameInput = Html.ref('LibraryGroupName', 'input')
export const selectGroupName = HtmlCommand.select(NameInput, () => LibraryMessage.FinishedAction())

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

export const LibraryGroupEditor = (
	h: Html.H<LibraryMessage>,
	{
		intl,
		editor,
		instances,
		groups: { groups, memberships },
		saving,
	}: {
		readonly intl: VIntl
		readonly editor: typeof GroupEditor.Type | null
		/** The instances that can go in a group. */
		readonly instances: ReadonlyArray<Instance>
		readonly groups: InstanceGroups
		readonly saving: boolean
	},
) => {
	const t = intl.formatMessage
	const making = editor !== null && editor.groupId === null
	const nameOf = (id: string) =>
		id === UNGROUPED
			? t(groupingMessages.ungrouped)
			: (groups.find((group) => group.id === id)?.name ?? t(messages.unknownGroup))
	const isGrouped = ({ id }: Instance) => (memberships[id]?.length ?? 0) > 0
	const row = (instance: Instance, members: ReadonlyArray<string>) => {
		const added = members.includes(instance.id)
		const groupId = making ? memberships[instance.id]?.[0] : undefined
		return h.div
			.key(instance.id)
			.class(
				'flex items-center justify-between gap-4 px-6 py-1.5 hover:bg-surface-3',
				added && 'opacity-60',
			)
			.children(
				h.div.class('flex min-w-0 items-center gap-2.5').children(
					InstanceIcon(h, {
						key: `member:${instance.id}`,
						props: {
							instanceId: instance.id,
							name: instance.name,
							iconPath: instance.iconPath,
							size: '2rem',
						},
					}),
					h.div
						.class('flex min-w-0 items-center gap-2')
						.children(
							h.span.class('truncate font-semibold text-contrast').children(instance.name),
							groupId !== undefined && TagItem(h).class('shrink-0').children(nameOf(groupId)),
						),
				),
				Button(h, {
					type: added ? 'outlined' : 'base',
					// Leaving Ungrouped takes a group to go to.
					disabled: added && editor?.groupId === UNGROUPED,
				})
					.attrs({
						'aria-pressed': added ? 'true' : 'false',
						'aria-label': t(messages.addWithName, { name: instance.name }),
					})
					.on('click', LibraryMessage.ToggledMember({ instanceId: instance.id }))
					.children(
						added && CheckIcon(h).attr('aria-hidden', 'true'),
						t(added ? messages.added : messages.add),
					),
			)
	}
	const body = ({ name, search, members }: typeof GroupEditor.Type) => {
		const query = search.trim().toLowerCase()
		const shown = instances
			.filter((instance) => instance.name.toLowerCase().includes(query))
			.toSorted(
				(a, b) =>
					(making ? Number(isGrouped(a)) - Number(isGrouped(b)) : 0) || numeric(a.name, b.name),
			)
		return [
			...(making
				? [
						h.form
							.key('name')
							.on(
								'submit',
								saving ? LibraryMessage.FinishedAction() : LibraryMessage.SavedGroupEditor(),
								{
									preventDefault: true,
								},
							)
							.class('flex flex-col gap-2.5 p-6')
							.children(
								h.label
									.attr('for', 'new-group-name')
									.class('font-semibold text-contrast')
									.children(t(messages.groupName)),
								Input(h, {
									key: 'group-name-input',
									id: 'new-group-name',
									value: name,
									maxlength: MAX_GROUP_NAME_LENGTH,
									autocomplete: 'off',
									placeholder: t(messages.groupNamePlaceholder),
									onInput: (value) =>
										LibraryMessage.ChangedGroupName({ name: String(value ?? '') }),
									input: (input) =>
										input.ref(NameInput).on('click', LibraryMessage.ClickedGroupName()),
								}),
							),
						h.div.key('divider').class('h-px bg-surface-4'),
					]
				: []),
			h.div
				.key('members')
				.class('flex h-[400px] flex-col gap-3 overflow-y-auto bg-surface-2 py-4')
				.children(
					h.div.class('px-6').children(
						Input(h, {
							key: 'member-search',
							type: 'search',
							value: search,
							icon: SearchIcon,
							placeholder: t(messages.searchMembers),
							inputAttrs: { 'aria-label': t(messages.searchMembers) },
							wrapperClass: 'w-full',
							onInput: (value) => LibraryMessage.SearchedMembers({ search: String(value ?? '') }),
						}),
					),
					shown.length === 0
						? h.div
								.class('flex items-center justify-center py-12 text-secondary')
								.children(t(messages.noMembersFound))
						: h.div
								.class('flex flex-col gap-1')
								.children(shown.map((instance) => row(instance, members))),
				),
		]
	}
	return NewModal(h, {
		key: 'group-editor',
		props: {
			open: editor?.open === true,
			header: making
				? t(messages.createGroup)
				: t(messages.groupMembers, { groupName: nameOf(editor?.groupId ?? UNGROUPED) }),
			noPadding: true,
			scrollable: true,
			actionsDivider: true,
			hasActions: true,
			width: '560px',
			maxWidth: '560px',
		},
		onEmit: {
			Hide: () => LibraryMessage.ClosedGroupEditor(),
			AfterHide: () => LibraryMessage.HidGroupEditor(),
		},
		slots: {
			body: editor === null ? null : h.div.class('contents').children(body(editor)),
			actions: h.div.class('flex items-center justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', LibraryMessage.ClosedGroupEditor())
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
				Button(h, {
					type: 'colored',
					color: 'brand',
					loading: saving,
					disabled: making && editor.name.trim() === '',
				})
					.on('click', LibraryMessage.SavedGroupEditor())
					.children(
						(making ? PlusIcon : CheckIcon)(h).attr('aria-hidden', 'true'),
						t(making ? messages.createGroup : commonMessages.saveChangesButton),
					),
			),
		},
	})
}
