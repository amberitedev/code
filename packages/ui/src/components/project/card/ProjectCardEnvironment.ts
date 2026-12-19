import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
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
})

type Side = 'required' | 'optional' | 'unsupported' | 'unknown'

/** The tag a project's client and server sides add to its card, or nothing when they say nothing. */
export const ProjectCardEnvironment = <M>(
	h: Html.H<M>,
	{
		intl,
		clientSide,
		serverSide,
	}: { readonly intl: VIntlFormatters; readonly clientSide: string; readonly serverSide: string },
) => {
	const client = clientSide as Side
	const server = serverSide as Side
	const shown =
		client === 'optional' && server === 'optional'
			? ([GlobeIcon, messages.clientOrServer] as const)
			: client === 'required' && server === 'required'
				? ([GlobeIcon, messages.clientAndServer] as const)
				: (client === 'optional' || client === 'required') &&
					  (server === 'optional' || server === 'unsupported')
					? ([ClientIcon, messages.client] as const)
					: (server === 'optional' || server === 'required') &&
						  (client === 'optional' || client === 'unsupported')
						? ([ServerIcon, messages.server] as const)
						: undefined
	return shown === undefined
		? undefined
		: TagItem(h).children(shown[0](h).attr('aria-hidden', 'true'), intl.formatMessage(shown[1]))
}
