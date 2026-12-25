import {
	type DesyncServerMode,
	DisplayStatus,
	ServerPackStatus,
	WorldKind,
} from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LinkIcon from '@modrinth/assets/icons/link-2.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import ShredderIcon from '@modrinth/assets/icons/shredder.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	name: { id: 'instance.server-modal.name', defaultMessage: 'Name' },
	address: { id: 'instance.server-modal.address', defaultMessage: 'Address' },
	resourcePack: { id: 'instance.server-modal.resource-pack', defaultMessage: 'Resource pack' },
	placeholderName: {
		id: 'instance.server-modal.placeholder-name',
		defaultMessage: 'Minecraft Server',
	},
	placeholderAddress: {
		id: 'app.world.server-modal.placeholder-address',
		defaultMessage: 'example.modrinth.gg',
	},
	addTitle: { id: 'instance.add-server.title', defaultMessage: 'Add a server' },
	addServer: { id: 'instance.add-server.add-server', defaultMessage: 'Add server' },
	addAndPlay: { id: 'instance.add-server.add-and-play', defaultMessage: 'Add and play' },
	editServer: { id: 'instance.edit-server.title', defaultMessage: 'Edit server' },
	editWorld: { id: 'instance.edit-world.title', defaultMessage: 'Edit world' },
	placeholderWorld: {
		id: 'instance.edit-world.placeholder-name',
		defaultMessage: 'Minecraft World',
	},
	resetIcon: { id: 'instance.edit-world.reset-icon', defaultMessage: 'Reset icon' },
	hideFromHome: {
		id: 'instance.edit-world.hide-from-home',
		defaultMessage: 'Hide from the Home page',
	},
	removeServer: {
		id: 'app.instance.worlds.remove-server-modal.title',
		defaultMessage: 'Remove server',
	},
	removeServerHeader: {
		id: 'app.instance.worlds.remove-server-modal.warning-header',
		defaultMessage: 'Removing {name}',
	},
	removeServerBody: {
		id: 'app.instance.worlds.remove-server-modal.warning-body',
		defaultMessage:
			'This server will be removed from your server list and from the in-game server list. You can add it again later if you know the address.',
	},
	deleteWorld: {
		id: 'app.instance.worlds.delete-world-modal.title',
		defaultMessage: 'Delete world',
	},
	deleteWorldHeader: {
		id: 'app.instance.worlds.delete-world-modal.warning-header',
		defaultMessage: 'Deleting {name}',
	},
	deleteWorldBody: {
		id: 'app.instance.worlds.delete-world-modal.warning-body',
		defaultMessage:
			'This world will be permanently deleted from this instance. This action cannot be undone.',
	},
	syncedServer: {
		id: 'app.instance.worlds.remove-server-modal.synced-header',
		defaultMessage: 'This server is synced',
	},
	syncedServerBody: {
		id: 'app.instance.worlds.remove-server-modal.synced-description',
		defaultMessage:
			'You can remove it from just this instance or from all synced instances. Removing it from only this instance will enable overrides, and this instance will no longer receive synced server changes.',
	},
	removeHere: {
		id: 'app.instance.worlds.remove-server-modal.remove-here',
		defaultMessage: 'Remove here',
	},
	removeEverywhere: {
		id: 'app.instance.worlds.remove-server-modal.remove-everywhere',
		defaultMessage: 'Remove everywhere',
	},
	desyncServer: { id: 'instance.worlds.desync-server.title', defaultMessage: 'Desync server' },
	desyncBody: {
		id: 'instance.worlds.desync-server.description',
		defaultMessage:
			'Do you want to keep this server in other synced instances, or remove it from them?',
	},
	keepElsewhere: {
		id: 'instance.worlds.desync-server.keep-elsewhere',
		defaultMessage: 'Keep in other instances',
	},
	removeElsewhere: {
		id: 'instance.worlds.desync-server.remove-elsewhere',
		defaultMessage: 'Remove from other instances',
	},
})

const packMessages = defineMessages({
	enabled: { id: 'instance.add-server.resource-pack.enabled', defaultMessage: 'Enabled' },
	prompt: { id: 'instance.add-server.resource-pack.prompt', defaultMessage: 'Prompt' },
	disabled: { id: 'instance.add-server.resource-pack.disabled', defaultMessage: 'Disabled' },
})
const PACK_STATUSES = ['enabled', 'prompt', 'disabled'] as const

const serverForm = { name: Schema.String, address: Schema.String, packStatus: ServerPackStatus }

/** The open popup of the Quickplay tab, and what is typed in it. */
export const WorldDialog = Schema.TaggedUnion({
	AddServer: serverForm,
	EditServer: {
		...serverForm,
		index: Schema.Number,
		hidden: Schema.Boolean,
		displayStatus: DisplayStatus,
	},
	EditWorld: {
		world: Schema.String,
		name: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
		resetIcon: Schema.Boolean,
		hidden: Schema.Boolean,
		displayStatus: DisplayStatus,
	},
	Remove: { name: Schema.String, world: WorldKind },
	Desync: { serverId: Schema.String },
})
export type WorldDialog = typeof WorldDialog.Type

interface DialogActions<M> {
	readonly edit: (dialog: WorldDialog) => M
	readonly close: M
	/** Saves a form. `play` joins the added server. */
	readonly submit: (play: boolean) => M
	/** Removes the world. `onlyHere` leaves a synced server in the other instances. */
	readonly remove: (onlyHere: boolean) => M
	readonly desync: (mode: DesyncServerMode) => M
}

/** The popup `dialog` names. It stays drawn after `open` goes false, while it fades out. */
export const WorldDialogs = <M>(
	h: Html.H<M>,
	{
		intl,
		dialog,
		open,
		actions,
	}: {
		readonly intl: VIntl
		readonly dialog: WorldDialog | null
		readonly open: boolean
		readonly actions: DialogActions<M>
	},
) => {
	const t = intl.formatMessage
	if (dialog === null) return null
	const modal = <R>(options: {
		readonly header: string
		readonly width: number
		readonly fade?: 'warning' | 'danger'
		readonly body: View.Content<M, R>
		readonly buttons: View.Children<M, never>
	}) =>
		NewModal(h, {
			key: dialog._tag,
			props: {
				open,
				header: options.header,
				width: `min(${options.width}px, calc(95vw - 10rem))`,
				hasActions: true,
				...(options.fade && { fade: options.fade, noPadding: true }),
			},
			onEmit: { Hide: () => actions.close, AfterHide: () => undefined },
			slots: {
				body: options.body,
				actions: h.div
					.class('flex flex-wrap justify-end gap-2')
					.children(
						Button(h, { type: 'outlined' })
							.on('click', actions.close)
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						options.buttons,
					),
			},
		})
	const save = (disabled: boolean) =>
		Button(h, { type: 'colored', color: 'brand', disabled })
			.on('click', actions.submit(false))
			.children(SaveIcon(h).attr('aria-hidden', 'true'), t(commonMessages.saveChangesButton))
	switch (dialog._tag) {
		case 'AddServer':
			return modal({
				header: t(messages.addTitle),
				width: 500,
				body: serverFields(h, intl, dialog, actions),
				buttons: [
					Button(h, { disabled: dialog.address === '' })
						.on('click', actions.submit(false))
						.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.addServer)),
					Button(h, { type: 'colored', color: 'brand', disabled: dialog.address === '' })
						.on('click', actions.submit(true))
						.children(PlayIcon(h).attr('aria-hidden', 'true'), t(messages.addAndPlay)),
				],
			})
		case 'EditServer':
			return modal({
				header: t(messages.editServer),
				width: 500,
				body: h.div.class('flex flex-col gap-3').children(
					serverFields(h, intl, dialog, actions),
					hideFromHome(h, intl, dialog.hidden, (hidden) => actions.edit({ ...dialog, hidden })),
				),
				buttons: [save(dialog.address === '')],
			})
		case 'EditWorld': {
			const icon = dialog.resetIcon ? null : dialog.iconUrl
			return modal({
				header: t(messages.editWorld),
				width: 500,
				body: h.div.class('flex flex-col gap-3').children(
					h.div.class('flex items-center gap-3').children(
						Avatar(h, { key: 'icon', props: { src: icon, alt: '', size: '48px' } }),
						h.div.class('flex min-w-0 flex-1 flex-col gap-2').children(
							label(h, 'world-name', t(messages.name)),
							Input(h, {
								key: 'name',
								id: 'world-name',
								value: dialog.name,
								placeholder: t(messages.placeholderWorld),
								autocomplete: 'off',
								wrapperClass: 'w-full',
								onInput: (name) => actions.edit({ ...dialog, name: String(name ?? '') }),
							}),
						),
					),
					hideFromHome(h, intl, dialog.hidden, (hidden) => actions.edit({ ...dialog, hidden })),
				),
				buttons: [
					Button(h, { disabled: icon === null })
						.on('click', actions.edit({ ...dialog, resetIcon: true }))
						.children(UndoIcon(h).attr('aria-hidden', 'true'), t(messages.resetIcon)),
					save(dialog.name === ''),
				],
			})
		}
		case 'Remove': {
			const server = dialog.world._tag === 'Server'
			if (dialog.world._tag === 'Server' && dialog.world.source === 'userSynced')
				return modal({
					header: t(messages.syncedServer),
					width: 560,
					fade: 'warning',
					body: h.div
						.class('flex flex-col gap-4 px-6 pt-6')
						.children(h.p.class('m-0 text-primary').children(t(messages.syncedServerBody))),
					buttons: [
						Button(h, { type: 'outlined', color: 'orange' })
							.on('click', actions.remove(false))
							.children(ShredderIcon(h).attr('aria-hidden', 'true'), t(messages.removeEverywhere)),
						Button(h, { type: 'colored', color: 'orange' })
							.on('click', actions.remove(true))
							.children(TrashIcon(h).attr('aria-hidden', 'true'), t(messages.removeHere)),
					],
				})
			const title = t(server ? messages.removeServer : messages.deleteWorld)
			return modal({
				header: title,
				width: 560,
				fade: 'danger',
				body: h.div.class('flex flex-col gap-4 px-6 pt-6').children(
					Admonition(h, {
						type: 'critical',
						header: t(server ? messages.removeServerHeader : messages.deleteWorldHeader, {
							name: dialog.name,
						}),
						body: t(server ? messages.removeServerBody : messages.deleteWorldBody),
					}).class('shadow-none'),
				),
				buttons: [
					Button(h, { type: 'colored', color: 'red' })
						.on('click', actions.remove(false))
						.children(TrashIcon(h).attr('aria-hidden', 'true'), title),
				],
			})
		}
		case 'Desync':
			return modal({
				header: t(messages.desyncServer),
				width: 540,
				body: h.p.class('m-0 text-secondary').children(t(messages.desyncBody)),
				buttons: [
					Button(h, {})
						.on('click', actions.desync('keepInOtherInstances'))
						.children(LinkIcon(h).attr('aria-hidden', 'true'), t(messages.keepElsewhere)),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', actions.desync('removeFromOtherInstances'))
						.children(TrashIcon(h).attr('aria-hidden', 'true'), t(messages.removeElsewhere)),
				],
			})
	}
}

const label = <M>(h: Html.H<M>, id: string, text: string) =>
	h.label.attr('for', id).class('font-semibold text-contrast').children(text)

const hideFromHome = <M>(
	h: Html.H<M>,
	intl: VIntl,
	hidden: boolean,
	onInput: (hidden: boolean) => M,
) =>
	Checkbox(h, {
		key: 'hide-from-home',
		value: hidden,
		label: intl.formatMessage(messages.hideFromHome),
		onInput,
	})

const serverFields = <M>(
	h: Html.H<M>,
	intl: VIntl,
	dialog: Extract<WorldDialog, { readonly _tag: 'AddServer' | 'EditServer' }>,
	{ edit }: DialogActions<M>,
) => {
	const t = intl.formatMessage
	return h.div.class('flex w-full flex-col gap-4').children(
		h.div.class('flex flex-col gap-2').children(
			label(h, 'server-name', t(messages.name)),
			Input(h, {
				key: 'name',
				id: 'server-name',
				value: dialog.name,
				placeholder: t(messages.placeholderName),
				autocomplete: 'off',
				wrapperClass: 'w-full',
				onInput: (name) => edit({ ...dialog, name: String(name ?? '') }),
			}),
		),
		h.div.class('flex flex-col gap-2').children(
			label(h, 'server-address', t(messages.address)),
			Input(h, {
				key: 'address',
				id: 'server-address',
				value: dialog.address,
				placeholder: t(messages.placeholderAddress),
				autocomplete: 'off',
				spellcheck: false,
				wrapperClass: 'w-full',
				onInput: (address) => edit({ ...dialog, address: String(address ?? '') }),
			}),
		),
		h.div.class('flex flex-col gap-2').children(
			h.span.class('font-semibold text-contrast').children(t(messages.resourcePack)),
			Combobox(h, {
				key: 'resource-pack',
				label: t(messages.resourcePack),
				value: dialog.packStatus,
				options: PACK_STATUSES.map((value) => ({ value, label: t(packMessages[value]) })),
				onSelect: (packStatus) => edit({ ...dialog, packStatus }),
			}),
		),
	)
}
