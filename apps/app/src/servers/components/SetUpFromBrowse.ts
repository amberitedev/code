import { CoreServers } from '@amberite/client-runtime/servers'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute, type ServerOpens, SetupFrom } from '../../routes.ts'
import { PickedProject } from '../../shell/new-instance.ts'
import { ServerSetupModal } from './ServerSetupModal.ts'

const openServer = (id: string, open: ServerOpens) =>
	Router.push(AppRoute, {
		_tag: 'ServerManageOverview',
		params: { id },
		search: { open },
	}).pipe(Command.asNoop)

/** Goes back from Browse to where `from` left the server: its setup, or its settings. */
export const backToSetup = (id: string, from: SetupFrom) =>
	openServer(id, from === 'onboarding' ? 'setup' : 'installation')

const SetUpFromBrowseEvents = UiSchema.TaggedEnum({
	/** The parent sets `project` null. */
	Closed: {},
})

/** The setup of the server that Browse was opened for, open while a `project` is picked for it. */
export const SetUpFromBrowse = Html.component({
	name: 'SetUpFromBrowse',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		from: SetupFrom,
		project: Schema.NullOr(PickedProject),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({ Done: {}, RequestedClose: {} }),
	events: SetUpFromBrowseEvents,
	queries: {
		servers: { query: CoreServers, args: ({ props: { coreId } }) => ({ coreId }) },
	},
})
	.make({
		init: () => null,
		update: {
			Done: ($) =>
				$.run(
					openServer($.props.serverId, $.props.from === 'onboarding' ? 'invite' : 'installation'),
				),
			RequestedClose: ($) => $.emit(SetUpFromBrowseEvents.Closed()),
		},
		view: (h) => {
			const { coreId, serverId, project } = h.props
			const server = AsyncResult.getOrElse(h.queries.servers, () => []).find(
				(each) => each.serverId === serverId,
			)
			return h.div.class('contents').children(
				server !== undefined &&
					ServerSetupModal(h, {
						key: 'setup',
						props: { open: project !== null, coreId, coreName: coreId, server, project },
						onEmit: {
							Done: () => ({ _tag: 'Done' }),
							Closed: () => ({ _tag: 'RequestedClose' }),
						},
					}),
			)
		},
	})
	.pipe(Component.provide(CoreServers.layer))
