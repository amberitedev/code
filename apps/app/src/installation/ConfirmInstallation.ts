import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HammerIcon from '@modrinth/assets/icons/hammer.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InlineBackup, Installed } from './InlineBackup.ts'

const messages = defineMessages({
	repairHeader: { id: 'instance.confirm-repair.header', defaultMessage: 'Repair {type}' },
	repairInstance: {
		id: 'instance.confirm-repair.body.instance',
		defaultMessage:
			'Repairing reinstalls the loader and Minecraft dependencies without deleting your content. This may resolve issues if your game is not launching due to launcher-related errors.',
	},
	repairServer: {
		id: 'instance.confirm-repair.body.server',
		defaultMessage:
			'Repairing reinstalls the loader and Minecraft dependencies without deleting your content. This may resolve issues if your server is not starting correctly.',
	},
	repairServerPack: {
		id: 'instance.confirm-repair.body.server-pack',
		defaultMessage:
			"Puts all of the modpack's files back, also the ones you edited. Mods and files you added stay.",
	},
	repairFollower: {
		id: 'instance.confirm-repair.body.server-following',
		defaultMessage:
			"Reinstalls the loader and Minecraft dependencies. If the instance has a modpack, this puts all of the modpack's files back, even the ones you edited. Mods and files you added stay.",
	},
	repair: { id: 'instance.confirm-repair.repair-button', defaultMessage: 'Repair' },
	instance: { id: 'instance.confirm-repair.instance-label', defaultMessage: 'instance' },
	server: { id: 'instance.confirm-repair.server-label', defaultMessage: 'server' },
	reinstall: { id: 'instance.confirm-reinstall.header', defaultMessage: 'Reinstall modpack' },
	reinstallWarning: {
		id: 'instance.confirm-reinstall.admonition-header',
		defaultMessage: 'Reinstallation warning',
	},
	reinstallBody: {
		id: 'instance.confirm-reinstall.admonition-body',
		defaultMessage:
			'Reinstalling will reset all installed or modified content to what is provided by the modpack, removing any mods or content you have added on top of the original installation.',
	},
	reinstallServerBody: {
		id: 'instance.confirm-reinstall.admonition-body.server',
		defaultMessage:
			"Mods and files you added or edited stay, unless the new pack changed them. Mods of the pack that you updated or deleted come back in the pack's version. Repair puts all of the pack's files back.",
	},
	unlinkHeader: { id: 'content.confirm-unlink.header', defaultMessage: 'Unlink modpack' },
	unlinkWarning: {
		id: 'content.confirm-unlink.admonition-header',
		defaultMessage: 'Unlinking modpack',
	},
	unlinkBody: {
		id: 'content.confirm-unlink.admonition-body',
		defaultMessage:
			'Mods and content will be merged with what you added on top of the modpack, and it will stop receiving updates.',
	},
	unlink: { id: 'content.confirm-unlink.unlink-button', defaultMessage: 'Unlink' },
	unlinkInstanceHeader: {
		id: 'content.confirm-unlink.instance.header',
		defaultMessage: 'Unlink from instance',
	},
	unlinkInstanceWarning: {
		id: 'content.confirm-unlink.instance.admonition-header',
		defaultMessage: 'Unlinking from the instance',
	},
	unlinkInstanceBody: {
		id: 'content.confirm-unlink.instance.admonition-body',
		defaultMessage:
			'This server stops following the instance. Its content stays on the server, but pushes from the instance no longer reach it.',
	},
	update: {
		id: 'content.confirm-modpack-update.header',
		defaultMessage: '{action, select, downgrade {Downgrade} other {Update}} modpack',
	},
	updateWarning: {
		id: 'content.confirm-modpack-update.admonition-header',
		defaultMessage: '{action, select, downgrade {Downgrade} other {Update}} warning',
	},
	updateBody: {
		id: 'content.confirm-modpack-update.admonition-body',
		defaultMessage:
			'{action, select, downgrade {Downgrading} other {Updating}} may cause compatibility issues. Mods or content you added on top of the modpack will be kept, but may not be compatible with the new version.',
	},
})

/** What a window of `ConfirmInstallation` asks about. */
export const InstallationAction = Schema.Literals([
	'repair',
	'reinstall',
	'unlink',
	'update',
	'downgrade',
])
export type InstallationAction = typeof InstallationAction.Type

const Message = UiSchema.TaggedEnum({
	Asked: { action: InstallationAction },
	ChangedBusy: { busy: Schema.Boolean },
	Confirmed: { action: InstallationAction },
	Hid: {},
})

const ConfirmInstallationEvents = UiSchema.TaggedEnum({
	Confirmed: { action: InstallationAction },
	/** The user backed out. The parent clears `action`. */
	Cancelled: {},
})

/** Asks before an instance's or a server's installation changes, with a backup to make first. */
export const ConfirmInstallation = Html.component({
	name: 'ConfirmInstallation',
	props: Schema.Struct({
		/** What to ask about, or null while it is closed. */
		action: Schema.NullOr(InstallationAction),
		of: Installed,
		/** The modpack, which a backup is named after. */
		packTitle: Schema.NullOr(Schema.String),
		/** The server follows an App instance, not a modpack. */
		followsInstance: Schema.Boolean,
		/** Whether a Shift-click does it without asking. */
		shiftSkips: Schema.Boolean,
	}),
	model: Schema.Struct({
		/** Kept while the window closes. */
		action: InstallationAction,
		opening: Schema.Number,
		backingUp: Schema.Boolean,
	}),
	message: Message,
	events: ConfirmInstallationEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ action: 'repair', opening: 0, backingUp: false }),
	subscriptions: ({ props }) => [
		Subscription.make('action', props.action, (action) =>
			action === null ? Stream.empty : Stream.make(Message.Asked({ action })),
		),
	],
	update: {
		Asked: ($, { action }) => $.set({ action, opening: $.model.opening + 1, backingUp: false }),
		ChangedBusy: ($, { busy }) => $.evolve({ backingUp: busy }),
		Confirmed: ($, { action }) => $.emit(ConfirmInstallationEvents.Confirmed({ action })),
		Hid: ($) => $.emit(ConfirmInstallationEvents.Cancelled()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { of, packTitle, followsInstance, shiftSkips } = h.props
		const action = h.props.action ?? model.action
		const isServer = of._tag === 'Server'
		const windows = {
			repair: {
				header: t(messages.repairHeader, {
					type: t(isServer ? messages.server : messages.instance),
				}),
				fade: 'standard',
				icon: HammerIcon,
				confirm: t(messages.repair),
				color: 'brand',
				warning: null,
			},
			reinstall: {
				header: t(messages.reinstall),
				fade: 'danger',
				icon: DownloadIcon,
				confirm: t(messages.reinstall),
				color: 'red',
				warning: [
					t(messages.reinstallWarning),
					t(isServer ? messages.reinstallServerBody : messages.reinstallBody),
				],
			},
			unlink: {
				header: t(followsInstance ? messages.unlinkInstanceHeader : messages.unlinkHeader),
				fade: 'warning',
				icon: UnlinkIcon,
				confirm: t(isServer && !followsInstance ? messages.unlinkHeader : messages.unlink),
				color: 'orange',
				warning: followsInstance
					? [t(messages.unlinkInstanceWarning), t(messages.unlinkInstanceBody)]
					: [t(messages.unlinkWarning), t(messages.unlinkBody)],
			},
			update: {
				header: t(messages.update, { action }),
				fade: 'warning',
				icon: DownloadIcon,
				confirm: t(messages.update, { action }),
				color: 'orange',
				warning: [t(messages.updateWarning, { action }), t(messages.updateBody, { action })],
			},
		} as const
		const shown = windows[action === 'downgrade' ? 'update' : action]
		const before =
			action === 'update' || action === 'downgrade'
				? `Before modpack ${action}`
				: `Before ${action}`
		return NewModal(h, {
			props: {
				open: h.props.action !== null,
				header: shown.header,
				fade: shown.fade,
				maxWidth: '500px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body:
					shown.warning === null
						? h.span
								.key('repair')
								.class('text-primary')
								.children(
									t(
										!isServer
											? messages.repairInstance
											: followsInstance
												? messages.repairFollower
												: packTitle !== null
													? messages.repairServerPack
													: messages.repairServer,
									),
								)
						: h.div
								.key('warned')
								.class('flex flex-col gap-6')
								.children(
									Admonition(h, {
										type: action === 'reinstall' ? 'critical' : 'warning',
										header: shown.warning[0],
										body: shown.warning[1],
									}).class('shadow-none'),
									InlineBackup(h, {
										key: `backup:${model.opening}`,
										props: {
											of,
											name: packTitle === null ? before : `${before} (${packTitle})`,
											shiftSkips,
										},
										onEmit: { Busy: ({ busy }) => Message.ChangedBusy({ busy }) },
									}),
								),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h)
						.on('click', Message.Hid())
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, {
						type: 'colored',
						color: shown.color,
						disabled: model.backingUp || h.props.action === null,
					})
						.on('click', Message.Confirmed({ action }))
						.children(shown.icon(h).attr('aria-hidden', 'true'), shown.confirm),
				),
			},
		})
	},
})
