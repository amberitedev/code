import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { AddCore } from '../servers/components/AddCore.ts'
import { NewServer } from '../servers/components/NewServer.ts'
import { ServerGrid } from '../servers/components/ServerGrid.ts'
import { RetryCores } from '../servers/retryCores.ts'
import { AccountRequired } from '../settings/AccountRequired.ts'
import { PageLayout } from '../shell/page-layout.ts'

const Open = Schema.Literals(['none', 'addCore', 'newServer'])

const Message = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	Opened: { open: Open },
	CreatedServer: { serverId: Schema.String },
	ClickedRetry: {},
	ClickedCoreSettings: {},
})

const ServersEvents = UiSchema.TaggedEnum({
	/** The Cores tab of settings was asked for. */
	CoreSettings: {},
})

const navigation = Router.navigable(AppRoute)

/** `/hosting/manage`: every server on the account's Cores, and where Cores and servers are added. */
export const ServersPage = Html.component({
	name: 'ServersPage',
	props: Schema.Struct({}),
	model: Schema.Struct({ search: Schema.String, open: Open }),
	message: Message,
	events: ServersEvents,
	queries: { cores: { query: AccountCores, args: () => ({}) } },
})
	.make({
		init: () => ({ search: '', open: 'none' }),
		update: {
			UpdatedSearch: ($, { search }) => $.evolve({ search }),
			Opened: ($, { open }) => $.evolve({ open }),
			CreatedServer: ($, { serverId }) =>
				$.evolve({ open: 'none' }).run(
					navigation.ServerManageOverview.push({ params: { id: serverId } }).pipe(Command.asNoop),
				),
			ClickedRetry: ($) => $.run(RetryCores.make({}).pipe(Command.asNoop)),
			ClickedCoreSettings: ($) => $.emit(ServersEvents.CoreSettings()),
		},
		head: () => [Head.title('Servers')],
		view: (h, model) => {
			const cores = AsyncResult.getOrElse(h.queries.cores, () => null) ?? []
			const listed = cores.map(({ id, name, address }) => ({ id, name, address }))
			const grid = (known: typeof listed | null) =>
				ServerGrid(h, {
					key: 'servers',
					props: { cores: known, search: model.search },
					onEmit: {
						UpdatedSearch: ({ search }) => Message.UpdatedSearch({ search }),
						NewServer: () => Message.Opened({ open: 'newServer' }),
						CoreSettings: () => Message.ClickedCoreSettings(),
					},
				})
			const centered = 'flex min-h-[60vh] grow items-center justify-center'
			return PageLayout(h, {
				main: h.div.class('relative mx-auto flex h-full w-full flex-col p-6').children(
					AsyncResult.match(h.queries.cores, {
						onInitial: () => grid(null),
						onFailure: () =>
							h.div.class(centered).children(
								EmptyState(h, {
									type: 'error',
									heading: 'Could not load your Cores',
									description: 'Check your connection, then try again.',
									actions: [
										Button(h, { disabled: h.isRunning(RetryCores) })
											.on('click', Message.ClickedRetry())
											.children(UpdatedIcon(h), 'Try again'),
										Button(h)
											.on('click', Message.ClickedCoreSettings())
											.children(SettingsIcon(h), 'Core settings'),
									],
								}),
							),
						onSuccess: ({ value }) =>
							value === null
								? h.div.class(centered).children(
										AccountRequired(h, {
											key: 'signed-out',
											props: {
												icon: ServerStackIcon,
												description: 'Sign in to host servers on a Core you control',
											},
										}),
									)
								: value.length === 0
									? h.div.class(centered).children(
											EmptyState(h, {
												type: 'empty',
												heading: 'Add a Core to host servers',
												description: 'A Core runs your servers on a computer you control.',
												actions: [
													Button(h, { type: 'colored', color: 'brand', size: 'lg' })
														.on('click', Message.Opened({ open: 'addCore' }))
														.children(LinkIcon(h), 'Add Core'),
												],
											}),
										)
									: grid(listed),
					}),
					AddCore(h, {
						key: 'add-core',
						props: { open: model.open === 'addCore' },
						onEmit: { Added: () => undefined, Hide: () => Message.Opened({ open: 'none' }) },
					}),
					NewServer(h, {
						key: 'new-server',
						props: { open: model.open === 'newServer', cores: listed },
						onEmit: {
							Created: ({ serverId }) => Message.CreatedServer({ serverId }),
							Hide: () => Message.Opened({ open: 'none' }),
						},
					}),
				),
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(AccountCores.layer, RetryCores.layer)))
