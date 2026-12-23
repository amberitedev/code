import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FilesPlace } from '../files/FileList.ts'
import { ServerManage, ServerTab } from '../servers/components/ServerManage.ts'
import { PageLayout } from '../shell/page-layout.ts'

/** `/hosting/manage/:id` and its tabs: one server of the account's Cores. */
export const ServerPage = Html.component({
	name: 'ServerPage',
	props: Schema.Struct({
		id: Schema.String,
		tab: ServerTab,
		files: FilesPlace,
		projectType: Schema.optional(Schema.String),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: { cores: { query: AccountCores, args: () => ({}) } },
})
	.make({
		init: () => null,
		update: ($) => $.model,
		head: () => [Head.title('Server')],
		view: (h) =>
			PageLayout(h, {
				main: h.div.class('contents').children(
					AsyncResult.match(h.queries.cores, {
						onInitial: () => null,
						onFailure: () =>
							EmptyState(h, {
								type: 'no-connection',
								heading: 'Could not load your Cores',
								description: 'Check your connection, then try again.',
							}),
						onSuccess: ({ value }) =>
							ServerManage(h, {
								key: 'server',
								props: {
									cores: (value ?? []).map(({ id, name }) => ({ id, name })),
									serverId: h.props.id,
									tab: h.props.tab,
									...(h.props.projectType === undefined
										? {}
										: { projectType: h.props.projectType }),
									files: h.props.files,
								},
							}),
					}),
				),
			}),
	})
	.pipe(Component.provide(AccountCores.layer))
