import { Server } from '@amberite/contracts/core'
import { TabbedModal } from '@amberite/ui/components/modal/TabbedModal'
import { serverSettingsTabDefinitions } from '@amberite/ui/layouts/shared/server-settings/tabs'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AdvancedSettings } from './settings/AdvancedSettings.ts'
import { BackupSettings } from './settings/BackupSettings.ts'
import { GeneralSettings } from './settings/GeneralSettings.ts'
import { ServerInstallationSettings } from './settings/ServerInstallationSettings.ts'
import { PropertiesSettings } from './settings/PropertiesSettings.ts'
import { SharingSettings } from './settings/SharingSettings.ts'

export const ServerSettingsTab = Schema.Literals([
	'general',
	'installation',
	'sharing',
	'backups',
	'properties',
	'advanced',
])
export type ServerSettingsTab = typeof ServerSettingsTab.Type

const isTab = Schema.is(ServerSettingsTab)

const Message = UiSchema.TaggedEnum({
	Opened: {},
	PickedTab: { value: Schema.String },
	RequestedClose: {},
	ChangedBusy: { busy: Schema.Boolean },
	ConfirmedDelete: {},
})

const ServerSettingsModalEvents = UiSchema.TaggedEnum({
	/** The user closed it. The parent sets `open` false. */
	Closed: {},
	/** The user confirmed deleting the server. The parent does it and sets `open` false. */
	Deleting: {},
})

/** A server's settings, each page saving what changed on it. Opens on `tab`, or on General. */
export const ServerSettingsModal = Html.component({
	name: 'ServerSettingsModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		coreId: Schema.String,
		coreName: Schema.String,
		server: Server,
		tab: Schema.optional(ServerSettingsTab),
	}),
	model: Schema.Struct({
		tab: ServerSettingsTab,
		/** The page changes the server, so it stays until that is over. */
		busy: Schema.Boolean,
	}),
	restore: (model) => ({ ...model, busy: false }),
	message: Message,
	events: ServerSettingsModalEvents,
	reads: { intl: I18n },
}).make({
	init: ($) => ({ tab: $.props.tab ?? 'general', busy: false }),
	subscriptions: ({ props }) => [
		Subscription.make('open', `${props.open} ${props.tab ?? ''}`, () =>
			props.open ? Stream.make(Message.Opened()) : Stream.empty,
		),
	],
	update: {
		Opened: ($) => $.evolve({ tab: $.props.tab ?? 'general' }),
		PickedTab: ($, { value }) =>
			isTab(value) && !$.model.busy ? $.evolve({ tab: value }) : $.model,
		RequestedClose: ($) => ($.model.busy ? $.model : $.emit(ServerSettingsModalEvents.Closed())),
		ChangedBusy: ($, { busy }) => $.evolve({ busy }),
		ConfirmedDelete: ($) => $.emit(ServerSettingsModalEvents.Deleting()),
	},
	view: (h, model) => {
		const { open, coreId, coreName, server } = h.props
		const tabs = serverSettingsTabDefinitions.filter(
			({ shown }) =>
				shown?.({
					serverStatus: server.installing ? 'installing' : 'available',
					isShared: server.linkedInstance === null && server.sharedInstanceId !== null,
				}) ?? true,
		)
		// A page that no longer applies, such as Sharing once unpublished, gives way to the first.
		const tab = tabs.some(({ id }) => id === model.tab) ? model.tab : 'general'
		const page = {
			key: tab,
			props: { coreId, coreName, server },
			onEmit: {
				Closed: () => Message.RequestedClose(),
				Busy: ({ busy }: { readonly busy: boolean }) => Message.ChangedBusy({ busy }),
				Deleting: () => Message.ConfirmedDelete(),
			},
		}
		return TabbedModal(h, {
			props: {
				open,
				header: h.reads.intl.formatMessage(commonMessages.settingsLabel),
				tabs: tabs.map(({ id, label, icon }) => ({ value: id, label, icon })),
				selected: tab,
				hasBreadcrumb: true,
				width: '980px',
				fillsHeight: true,
				disableClose: model.busy,
			},
			onEmit: {
				Hide: () => Message.RequestedClose(),
				AfterHide: () => undefined,
				Selected: ({ value }) => Message.PickedTab({ value }),
			},
			slots: {
				breadcrumb: [
					h.span.class('truncate').children(coreName),
					ChevronRightIcon(h).class('size-[1em] shrink-0').attr('aria-hidden', 'true'),
					h.span.class('truncate').children(server.name),
				],
				content:
					tab === 'general'
						? GeneralSettings(h, page)
						: tab === 'installation'
							? ServerInstallationSettings(h, page)
							: tab === 'sharing'
								? SharingSettings(h, page)
								: tab === 'backups'
									? BackupSettings(h, page)
									: tab === 'properties'
										? PropertiesSettings(h, page)
										: AdvancedSettings(h, page),
			},
		})
	},
})
