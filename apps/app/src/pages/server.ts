import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { I18n } from '@amberite/ui/providers/i18n'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Head, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute, ServerOpens } from '../routes.ts'
import { FilesPlace } from '../files/FileList.ts'
import { serverError, ServerManage, ServerTab } from '../servers/components/ServerManage.ts'
import { RetryCores } from '../servers/retryCores.ts'
import { PageLayout } from '../shell/page-layout.ts'

const Message = UiSchema.TaggedEnum({ ClickedRetry: {}, SignedOut: {} })

/** The list, which asks to sign in. */
const toList = Router.replace(AppRoute, { _tag: 'Servers', params: {}, search: {} }).pipe(
	Command.asNoop,
)

/** `/hosting/manage/:id` and its tabs: one server of the account's Cores. */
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
	reads: { intl: I18n },
	queries: { cores: { query: AccountCores, args: () => ({}) } },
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
			SignedOut: ($) => $.run(toList),
		},
		head: () => [Head.title('Server')],
		view: (h) =>
			PageLayout(h, {
				main: h.div.class('contents').children(
					AsyncResult.match(h.queries.cores, {
						onInitial: () => null,
						onFailure: () => serverError(h, h.reads.intl, true, Message.ClickedRetry()),
						onSuccess: ({ value }) =>
							value !== null &&
							ServerManage(h, {
								key: 'server',
								props: {
									cores: value.map(({ id, name }) => ({ id, name })),
									serverId: h.props.id,
									tab: h.props.tab,
									...(h.props.projectType === undefined
										? {}
										: { projectType: h.props.projectType }),
									files: h.props.files,
									open: h.props.open,
								},
							}),
					}),
				),
			}),
	})
	.pipe(Component.provide(Layer.mergeAll(AccountCores.layer, RetryCores.layer)))
