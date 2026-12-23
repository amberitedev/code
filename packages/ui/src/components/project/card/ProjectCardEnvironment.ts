import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../../composables/i18n.ts'
import { TagItem } from '../../base/TagItem.ts'

const messages = defineMessages({
	clientOrServer: {
		id: 'project-card.environment.client-or-server',
		defaultMessage: 'Client or server',
	},
	clientAndServer: {
		id: 'project-card.environment.client-and-server',
		defaultMessage: 'Client and server',
	},
	client: { id: 'project-card.environment.client', defaultMessage: 'Client' },
	server: { id: 'project-card.environment.server', defaultMessage: 'Server' },
	singleplayer: { id: 'project-card.environment.singleplayer', defaultMessage: 'Singleplayer' },
	dedicatedServer: {
		id: 'project-card.environment.dedicated-server',
		defaultMessage: 'Dedicated server',
	},
})

/** The tag a project's v3 `environment` adds to its card, or nothing when it says nothing. */
export const ProjectCardEnvironment = <M>(
	h: Html.H<M>,
	{ intl, environment }: { readonly intl: VIntlFormatters; readonly environment: string },
) => {
	const shown = (() => {
		switch (environment) {
			case 'client_or_server':
			case 'client_or_server_prefers_both':
				return [GlobeIcon, messages.clientOrServer] as const
			case 'client_and_server':
				return [GlobeIcon, messages.clientAndServer] as const
			case 'client_only':
			case 'client_only_server_optional':
				return [ClientIcon, messages.client] as const
			case 'server_only':
			case 'server_only_client_optional':
				return [ServerIcon, messages.server] as const
			case 'singleplayer_only':
				return [UserIcon, messages.singleplayer] as const
			case 'dedicated_server_only':
				return [ServerIcon, messages.dedicatedServer] as const
			default:
				return undefined
		}
	})()
	return shown === undefined
		? undefined
		: TagItem(h).children(shown[0](h).attr('aria-hidden', 'true'), intl.formatMessage(shown[1]))
}
