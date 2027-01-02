import { ToolbarTabs } from '@amberite/ui/components/base/ToolbarTabs'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	label: { id: 'app.instance.servers.switch-label', defaultMessage: 'Server' },
	all: { id: 'app.instance.servers.all', defaultMessage: 'All servers' },
})

/** An instance and the servers inside it, as its tabs offer them. */
export const ServersInside = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	servers: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
})

const pages = {
	overview: { instance: AppRoute.InstanceOverview, server: AppRoute.ServerManageOverview },
	content: { instance: AppRoute.InstanceContent, server: AppRoute.ServerManageContent },
	files: { instance: AppRoute.InstanceFiles, server: AppRoute.ServerManageFiles },
	access: { instance: AppRoute.InstanceShare, server: AppRoute.ServerManageAccess },
	// An instance has neither of its own.
	backups: { instance: null, server: AppRoute.ServerManageBackups },
	play: { instance: null, server: AppRoute.ServerManagePlay },
}

/** The instance's tabs that show one of its servers at a time. */
export type ServerSwitchPage = keyof typeof pages

/**
 * Picks whose page a tab of the instance shows: the instance's own, or one server's. `picked` is a
 * server's id, or null for the instance, which on Overview stands for all its servers together.
 */
export const ServerSwitch = <M>(
	h: Html.H<M>,
	{
		intl,
		inside: { instanceId, instanceName, servers },
		page,
		picked,
	}: {
		readonly intl: VIntl
		readonly inside: typeof ServersInside.Type
		readonly page: ServerSwitchPage
		readonly picked: string | null
	},
) => {
	const { instance, server } = pages[page]
	return ToolbarTabs(h, {
		key: 'server-switch',
		label: intl.formatMessage(messages.label),
		value: picked ?? instanceId,
		tabs: [
			...(instance === null
				? []
				: [
						{
							value: instanceId,
							label: page === 'overview' ? intl.formatMessage(messages.all) : instanceName,
							href: instance.href({ params: { id: instanceId } }),
						},
					]),
			...servers.map(({ id, name }) => ({
				value: id,
				label: name,
				href: server.href({ params: { id } }),
			})),
		],
	})
}
