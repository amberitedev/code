import { IconConfig, Instance } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import {
	IconEditorModal,
	randomIcon,
} from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { InstanceIconPicker } from '@amberite/ui/components/base/InstanceIconPicker'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { DuplicateInstance } from '../commands.ts'
import { CopiedIcon, PickIcon, RecentIcons, recoloured, SetCopiedIcon } from '../icons.ts'
import { copyName } from '../instance.ts'
import { drawnIcon } from './DrawnIcon.ts'

const messages = defineMessages({
	header: { id: 'app.instance.duplicate-modal.header', defaultMessage: 'Duplicate' },
	name: { id: 'app.instance.duplicate-modal.name.label', defaultMessage: 'Name' },
	duplicate: { id: 'app.instance.duplicate-modal.duplicate', defaultMessage: 'Duplicate' },
})

const Message = UiSchema.TaggedEnum({
	TypedName: { name: Schema.String },
	ClickedUploadIcon: {},
	PickedIcon: { path: Schema.NullOr(Schema.String) },
	ClickedRemoveIcon: {},
	ClickedRandomizeIcon: {},
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClickedDuplicate: {},
	Duplicated: { instanceId: Schema.String },
	Finished: {},
	Failed: { reason: Schema.String },
	IconFailed: { reason: Schema.String },
	RequestedHide: {},
})

/** The settings an icon was drawn from, for the icon editor to start on. */
const configOf = (icon: CopiedIcon, { iconConfig }: Instance) =>
	icon._tag === 'Drawn' ? icon.config : icon._tag === 'Same' ? iconConfig : null

const failed = (intl: VIntl, reason: string) =>
	NotificationChange.Added({
		notification: {
			title: intl.formatMessage(commonMessages.errorNotificationTitle),
			text: reason,
			type: 'error',
		},
	})

const DuplicateInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** Names the copy of an instance and picks its icon, then starts it. Give each opening its own key. */
export const DuplicateInstanceModalNoDeps = Html.component({
	name: 'DuplicateInstanceModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({
		name: Schema.String,
		icon: CopiedIcon,
		iconEditor: Schema.Boolean,
	}),
	message: Message,
	events: DuplicateInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
	},
}).make({
	init: ($) => ({
		name: copyName($.props.instance.name),
		icon: recoloured($.props.instance.iconConfig),
		iconEditor: false,
	}),
	update: {
		TypedName: ($, { name }) => $.evolve({ name }),
		ClickedUploadIcon: ($) =>
			$.run(PickIcon.make().pipe(Command.map((path) => Message.PickedIcon({ path })))),
		PickedIcon: ($, { path }) =>
			path === null ? $.model : $.evolve({ icon: CopiedIcon.cases.File.make({ path }) }),
		ClickedRemoveIcon: ($) => $.evolve({ icon: CopiedIcon.cases.None.make({}) }),
		ClickedRandomizeIcon: ($) => {
			const icon = randomIcon(configOf($.model.icon, $.props.instance))
			return icon === undefined ? $.model : $.evolve({ icon: CopiedIcon.cases.Drawn.make(icon) })
		},
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open }),
		SavedIcon: ($, icon) =>
			$.evolve({
				icon: CopiedIcon.cases.Drawn.make({ config: icon.config, symbolAsset: icon.symbolAsset }),
				iconEditor: false,
			}),
		ClickedDuplicate: ($) =>
			$.run(
				DuplicateInstance.make({
					instanceId: $.props.instance.id,
					name: $.model.name.trim() || copyName($.props.instance.name),
				}).pipe(
					Command.match({
						onSuccess: (instanceId) => Message.Duplicated({ instanceId }),
						onFailure: ({ reason }) => Message.Failed({ reason }),
					}),
				),
			),
		Duplicated: ($, { instanceId }) => {
			const { icon } = $.model
			return icon._tag === 'Same'
				? $.emit(DuplicateInstanceModalEvents.Closed())
				: $.run(
						SetCopiedIcon.make({ instanceId, icon }).pipe(
							Command.match({
								onSuccess: () => Message.Finished(),
								onFailure: ({ reason }) => Message.IconFailed({ reason }),
							}),
						),
					)
		},
		Finished: ($) => $.emit(DuplicateInstanceModalEvents.Closed()),
		// The copy exists, so another try here would make a second one.
		IconFailed: ($, { reason }) =>
			$.send(Notifications, failed($.reads.intl, reason)).emit(
				DuplicateInstanceModalEvents.Closed(),
			),
		Failed: ($, { reason }) => $.send(Notifications, failed($.reads.intl, reason)),
		RequestedHide: ($) => $.emit(DuplicateInstanceModalEvents.Closed()),
	},
	view: (h, { name, icon, iconEditor }) => {
		const t = h.reads.intl.formatMessage
		const { open, instance } = h.props
		const starting = h.isRunning(DuplicateInstance) || h.isRunning(SetCopiedIcon)
		const iconPath =
			icon._tag === 'Same' ? instance.iconPath : icon._tag === 'File' ? icon.path : null
		const drawn = icon._tag === 'Drawn' ? drawnIcon(h, icon.config, '') : undefined
		const picker = InstanceIconPicker(h, {
			intl: h.reads.intl,
			picture:
				drawn === undefined
					? InstanceIcon(h, {
							key: 'icon',
							props: {
								instanceId: instance.id,
								name: '',
								iconPath,
								size: '100%',
								noShadow: true,
							},
						})
					: h.div
							.key('drawn')
							.class('avatar no-shadow')
							.style({ '--_size': '100%' })
							.children(drawn),
			randomizing: false,
			onUpload: Message.ClickedUploadIcon(),
			onRemove: drawn === undefined && iconPath === null ? undefined : Message.ClickedRemoveIcon(),
			onRandomize: Message.ClickedRandomizeIcon(),
			onCustomize: Message.ToggledIconEditor({ open: true }),
		})
		return h.div.class('contents').children(
			NewModal(h, {
				props: {
					open,
					header: t(messages.header),
					width: '32rem',
					maxWidth: '32rem',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						picker,
						h.div.class('flex flex-col gap-2').children(
							h.label
								.attr('for', 'duplicate-instance-name')
								.class('font-semibold text-contrast')
								.children(t(messages.name)),
							Input(h, {
								id: 'duplicate-instance-name',
								value: name,
								placeholder: copyName(instance.name),
								maxlength: 80,
								autocomplete: 'off',
								onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
							}),
						),
					),
					actions: h.div
						.class('flex justify-end gap-2')
						.children(
							Button(h, { type: 'outlined', disabled: starting })
								.on('click', Message.RequestedHide())
								.children(XIcon(h), t(commonMessages.cancelButton)),
							Button(h, { type: 'colored', color: 'brand', disabled: starting })
								.on('click', Message.ClickedDuplicate())
								.children(CopyIcon(h), t(messages.duplicate)),
						),
				},
			}),
			IconEditorModal(h, {
				key: 'icon-editor',
				props: {
					open: iconEditor,
					config: configOf(icon, instance),
					recents: AsyncResult.isSuccess(h.queries.recentIcons) ? h.queries.recentIcons.value : [],
					saving: false,
				},
				onEmit: {
					Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
					Hide: () => Message.ToggledIconEditor({ open: false }),
				},
			}),
		)
	},
})

export const DuplicateInstanceModal = DuplicateInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(DuplicateInstance.layer, SetCopiedIcon.layer, PickIcon.layer, RecentIcons.layer),
	),
)
