import { AccountCores } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { AddCore } from '../servers/components/AddCore.ts'
import { ManageCores } from '../servers/components/ManageCores.ts'
import { NewServer } from '../servers/components/NewServer.ts'
import { ServerGrid } from '../servers/components/ServerGrid.ts'
import { PageLayout } from '../shell/page-layout.ts'

const Open = Schema.Literals(['none', 'addCore', 'cores', 'newServer'])

const Message = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	Opened: { open: Open },
	CreatedServer: { serverId: Schema.String },
})

const navigation = Router.navigable(AppRoute)

/** `/hosting/manage`: every server on the account's Cores, and where Cores and servers are added. */
export const ServersPage = Html.component({
	name: 'ServersPage',
	props: Schema.Struct({}),
	model: Schema.Struct({ search: Schema.String, open: Open }),
	message: Message,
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
		},
		head: () => [Head.title('Servers')],
		view: (h, model) => {
			const cores = AsyncResult.getOrElse(h.queries.cores, () => null) ?? []
			const listed = cores.map(({ id, name }) => ({ id, name }))
			const addCore = Button(h, { type: 'colored', color: 'brand' })
				.on('click', Message.Opened({ open: 'addCore' }))
				.children(PlusIcon(h), 'Add Core')
			return PageLayout(h, {
				main: h.div.class('flex flex-col gap-4 p-6').children(
					h.div.class('flex items-center gap-2').children(
						h.h1.class('m-0 grow text-2xl font-extrabold text-contrast').children('Servers'),
						cores.length > 0 && [
							Button(h, {})
								.on('click', Message.Opened({ open: 'cores' }))
								.children(ServerStackIcon(h), 'Cores'),
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.Opened({ open: 'newServer' }))
								.children(PlusIcon(h), 'New server'),
						],
					),
					Input(h, {
						key: 'search',
						value: model.search,
						icon: SearchIcon,
						placeholder: 'Search servers...',
						clearable: true,
						onInput: (value) => Message.UpdatedSearch({ search: String(value ?? '') }),
						onClear: Message.UpdatedSearch({ search: '' }),
					}),
					AsyncResult.match(h.queries.cores, {
						onInitial: () => null,
						onFailure: () =>
							EmptyState(h, {
								type: 'no-connection',
								heading: 'Could not load your Cores',
								description: 'Check your connection, then try again.',
							}),
						onSuccess: ({ value }) =>
							value === null
								? EmptyState(h, {
										type: 'no-documents',
										heading: 'Sign in to see your servers',
										description: 'Your servers live on the Cores paired to your account.',
									})
								: value.length === 0
									? EmptyState(h, {
											type: 'no-documents',
											heading: 'Add a Core to host servers',
											description:
												'A Core is a computer that runs your servers. Install it, then enter the code it shows.',
											actions: [addCore],
										})
									: ServerGrid(h, {
											key: 'servers',
											props: { cores: listed, search: model.search },
										}),
					}),
					AddCore(h, {
						key: 'add-core',
						props: { open: model.open === 'addCore' },
						onEmit: { Hide: () => Message.Opened({ open: 'none' }) },
					}),
					ManageCores(h, {
						key: 'cores',
						props: { open: model.open === 'cores', cores: listed },
						onEmit: {
							AddCore: () => Message.Opened({ open: 'addCore' }),
							Hide: () => Message.Opened({ open: 'none' }),
						},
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
	.pipe(Component.provide(AccountCores.layer))
