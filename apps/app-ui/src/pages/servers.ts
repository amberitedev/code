import { AccountCores } from '@amberite/client-runtime/servers'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ServerGrid } from '../servers/components/ServerGrid.ts'
import { PageLayout } from '../shell/page-layout.ts'

const Message = UiSchema.TaggedEnum({ UpdatedSearch: { search: Schema.String } })

/** `/hosting/manage`: every server on the account's Cores. */
export const ServersPage = Html.component({
	name: 'ServersPage',
	props: Schema.Struct({}),
	model: Schema.Struct({ search: Schema.String }),
	message: Message,
	queries: { cores: { query: AccountCores, args: () => ({}) } },
})
	.make({
		init: () => ({ search: '' }),
		update: { UpdatedSearch: ($, { search }) => $.evolve({ search }) },
		head: () => [Head.title('Servers')],
		view: (h, model) =>
			PageLayout(h, {
				main: h.div.class('flex flex-col gap-4 p-6').children(
					h.h1.class('m-0 text-2xl font-extrabold text-contrast').children('Servers'),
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
											heading: 'No Cores yet',
											description: 'Install a Core on a computer and pair it to host servers here.',
										})
									: ServerGrid(h, {
											key: 'servers',
											props: {
												cores: value.map(({ id, name }) => ({ id, name })),
												search: model.search,
											},
										}),
					}),
				),
			}),
	})
	.pipe(Component.provide(AccountCores.layer))
