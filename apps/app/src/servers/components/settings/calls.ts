import { InviteLink } from '@amberite/contracts/backend'
import { Machine, Performance, Properties, Server, Startup } from '@amberite/contracts/core'
import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { NotificationChange, type NotificationType } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Query, UiSchema } from 'effect/ui'

import { causeMessage } from '../../../causeMessage.ts'
import { onCore } from '../../onCore.ts'

/** What each settings page is given. */
export const pageProps = {
	coreId: Schema.String,
	coreName: Schema.String,
	server: Server,
}

export const PageEvents = UiSchema.TaggedEnum({
	/** The page left the settings, for something else it opened or started. */
	Closed: {},
	/** While it changes the server in steps, which the page going away would cut short. */
	Busy: { busy: Schema.Boolean },
	/** The user confirmed deleting the server. The server's own page does it, as this one goes with it. */
	Deleting: {},
})

/** The server a command changes. */
export const target = { coreId: Schema.String, serverId: Schema.String }

export const targetOf = ({
	coreId,
	server,
}: {
	readonly coreId: string
	readonly server: Server
}) => ({ coreId, serverId: server.serverId })

export const toast = (type: NotificationType, title: string, text: string) =>
	NotificationChange.Added({ notification: { type, title, text } })

export const savedToast = () =>
	toast('success', 'Server settings updated', 'Your server settings were successfully changed.')

/** A setting could not be read. */
class SettingUnread extends Schema.TaggedError<SettingUnread>()('SettingUnread', {
	message: Schema.String,
}) {}

const unread = Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
	Effect.fail(new SettingUnread({ message: causeMessage(cause) })),
)

/** The server's `server.properties`. */
export class ServerProperties extends Query.Service<ServerProperties>()(
	'servers/ServerProperties',
	{ args: target, success: Properties, error: SettingUnread, staleTime: '0 millis' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }) =>
					onCore(cores, coreId, (core) => core.GetProperties({ serverId })).pipe(unread),
		),
	)
}

/** The Java a server starts with. */
export class ServerStartup extends Query.Service<ServerStartup>()('servers/ServerStartup', {
	args: target,
	success: Startup,
	error: SettingUnread,
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }) =>
					onCore(cores, coreId, (core) => core.GetStartup({ serverId })).pipe(unread),
		),
	)
}

/** A server's memory, Java flags and restarts. */
export class ServerPerformance extends Query.Service<ServerPerformance>()(
	'servers/ServerPerformance',
	{ args: target, success: Performance, error: SettingUnread, staleTime: '0 millis' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }) =>
					onCore(cores, coreId, (core) => core.GetPerformance({ serverId })).pipe(unread),
		),
	)
}

/** The computer a Core runs on. */
export class CoreMachine extends Query.Service<CoreMachine>()('servers/CoreMachine', {
	args: { coreId: Schema.String },
	success: Machine,
	error: SettingUnread,
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }) =>
					onCore(cores, coreId, (core) => core.GetMachine()).pipe(unread),
		),
	)
}

/** The invite links of a share that still work. */
export class ServerInvites extends Query.Service<ServerInvites>()('servers/ServerInvites', {
	args: { shareId: Schema.String },
	success: Schema.Array(InviteLink),
	error: SettingUnread,
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ shareId }) =>
					backend.ListInvites({ id: shareId }).pipe(unread),
		),
	)
}
