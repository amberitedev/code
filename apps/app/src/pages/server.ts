import type { Server } from '@amberite/contracts/core'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { CoreServers } from '@amberite/client-runtime/servers'
import { I18n } from '@amberite/ui/providers/i18n'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Head, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FilesPlace } from '../files/FileList.ts'
import { InstanceFrame, type InstanceTab } from '../playing/components/InstanceFrame.ts'
import { ProvideInstanceSettings } from '../playing/openInstanceSettings.ts'
import { AppRoute, ServerOpens } from '../routes.ts'
import { serverError, ServerManage, ServerTab } from '../servers/components/ServerManage.ts'
import { RetryCores } from '../servers/retryCores.ts'
import { SettingsTab } from '../settings/message.ts'
import { coresOf, instanceOfServer, serversOf } from '../sharing/linked-servers.ts'
import { PageLayout } from '../shell/page-layout.ts'

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	SignedOut: {},
	OpenedAppSettings: { tab: SettingsTab },
})

const ServerPageEvents = UiSchema.TaggedEnum({
	/** The instance's settings asked for the App settings. */
	OpenAppSettings: { tab: SettingsTab },
})

const toHome = Router.replace(AppRoute, { _tag: 'Home', params: {}, search: {} }).pipe(
	Command.asNoop,
)

/** The instance's tab each page of a server is in, and that tab's own address. */
const places = {
	overview: { tab: 'overview', route: AppRoute.InstanceOverview },
	content: { tab: 'content', route: AppRoute.InstanceContent },
	files: { tab: 'files', route: AppRoute.InstanceFiles },
	access: { tab: 'share', route: AppRoute.InstanceShare },
	history: { tab: 'history', route: AppRoute.InstanceHistory },
	backups: { tab: 'worlds', route: AppRoute.InstanceWorlds },
	play: { tab: 'worlds', route: AppRoute.InstanceWorlds },
} satisfies Record<ServerTab, { readonly tab: InstanceTab; readonly route: unknown }>

/**
 * `/hosting/manage/:id` and its tabs: one server of the account's Cores, inside the page of the
 * instance it belongs to. A server whose instance is not on this computer keeps a page of its own.
 */
export const ServerPage = Html.component({
	name: 'ServerPage',
	props: Schema.Struct({
		id: Schema.String,
		tab: ServerTab,
		files: FilesPlace,
		projectType: Schema.optional(Schema.String),
		open: Schema.optional(ServerOpens),
	}),
	model: Schema.Null,
	message: Message,
	events: ServerPageEvents,
	reads: { intl: I18n },
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
})
	.make({
		init: () => null,
		subscriptions: ({ queries }) => [
			AsyncResult.isSuccess(queries.cores) &&
				queries.cores.value === null &&
				Subscription.make('signed-out', null, () => Stream.succeed(Message.SignedOut())),
		],
		update: {
			ClickedRetry: ($) => $.run(RetryCores.make({}).pipe(Command.asNoop)),
			SignedOut: ($) => $.run(toHome),
			OpenedAppSettings: ($, { tab }) => $.emit(ServerPageEvents.OpenAppSettings({ tab })),
		},
		head: () => [Head.title('Server')],
		view: (h) => {
			const { id, tab, projectType, files, open } = h.props
			const { cores, instances, servers } = h.queries
			const found = servers
				.flatMap(({ result }): ReadonlyArray<Server> => AsyncResult.getOrElse(result, () => []))
				.find(({ serverId }) => serverId === id)
			const instance =
				found &&
				instanceOfServer(
					found,
					AsyncResult.getOrElse(instances, () => []),
				)
			const manage = (inside?: (typeof ServerManage)['props']['Type']['inside']) =>
				ServerManage(h, {
					key: 'server',
					props: {
						cores: coresOf(cores).map(({ id, name }) => ({ id, name })),
						serverId: id,
						tab,
						...(projectType === undefined ? {} : { projectType }),
						files,
						open,
						inside,
					},
				})
			const page = () => {
				if (AsyncResult.isFailure(cores))
					return serverError(h, h.reads.intl, true, Message.ClickedRetry())
				if (AsyncResult.isInitial(instances) || !AsyncResult.isSuccess(cores)) return null
				if (cores.value === null) return null
				if (instance === undefined) return manage()
				const place = places[tab]
				return ProvideInstanceSettings(h, {
					key: `instance:${instance.id}`,
					view: () =>
						InstanceFrame(h, {
							props: {
								instanceId: instance.id,
								tab: place.tab,
								path: place.route.href({ params: { id: instance.id } }),
								serverPicked: true,
							},
							onEmit: { OpenAppSettings: ({ tab }) => Message.OpenedAppSettings({ tab }) },
							slots: {
								default: manage({
									instanceId: instance.id,
									instanceName: instance.name,
									servers: serversOf(instance, cores, servers).map(({ server }) => ({
										id: server.serverId,
										name: server.name,
									})),
								}),
							},
						}),
				})
			}
			return PageLayout(h, { main: h.div.class('contents').children(page()) })
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(AccountCores.layer, LocalInstances.layer, CoreServers.layer, RetryCores.layer),
		),
	)
