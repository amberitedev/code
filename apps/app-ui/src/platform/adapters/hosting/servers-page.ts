import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import { Schema } from 'effect'
import { Html } from 'effect/ui/html'

import { CoreServers } from '../../../features/servers/core-servers.ts'
import { AppRoute } from '../../../routes.ts'
import { useRootBreadcrumb } from '../../../shared/breadcrumbs/index.ts'

/** The Servers page, loaded on its own by `app.ts`. */
export const ServersPage = Html.component({
	name: 'ServersPage',
	model: Schema.Null,
	message: Schema.Never,
}).make({
	init: () => null,
	update: ($) => $.model,
	subscriptions: () =>
		useRootBreadcrumb({
			slot: 'root',
			id: 'servers',
			label: 'Servers',
			to: AppRoute.Servers.href(),
			visual: { type: 'icon', icon: ServerStackIcon },
		}),
	view: (h) => CoreServers(h, {}),
})
