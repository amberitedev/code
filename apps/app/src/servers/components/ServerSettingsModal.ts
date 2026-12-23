import { Server } from '@amberite/contracts/core'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({ Hid: {} })

const ServerSettingsModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** Holds the place of the server's settings window, which replaces this file. */
export const ServerSettingsModal = Html.component({
	name: 'ServerSettingsModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		coreId: Schema.String,
		coreName: Schema.String,
		server: Server,
		tab: Schema.optional(
			Schema.Literals(['general', 'installation', 'sharing', 'backups', 'properties', 'advanced']),
		),
	}),
	model: Schema.Null,
	message: Message,
	events: ServerSettingsModalEvents,
}).make({
	init: () => null,
	update: { Hid: ($) => $.emit(ServerSettingsModalEvents.Closed()) },
	view: (h) =>
		NewModal(h, {
			props: { open: h.props.open, header: 'Server settings' },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: { body: h.p.class('m-0').children(h.props.server.name) },
		}),
})
