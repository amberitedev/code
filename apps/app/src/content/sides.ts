import type { ContentSide as Side } from '@amberite/contracts/engine'
import { defineMessages, type MessageDescriptor } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'

import { type ContentEntry, enabledSides, environmentOf, isPlayerOnly } from './content.ts'

export type ContentSide = typeof Side.Type

const messages = defineMessages({
	notInstalledLock: {
		id: 'hosting.content.enabled-for.client-only-not-installed-lock',
		defaultMessage: 'Players get this client-only file with the pack.',
	},
	resourcePackLock: {
		id: 'hosting.content.enabled-for.resource-pack-lock',
		defaultMessage: 'Resource packs can only be enabled for players.',
	},
	shaderLock: {
		id: 'hosting.content.enabled-for.shader-lock',
		defaultMessage: 'Shaders can only be enabled for players.',
	},
	unknownEnvironment: {
		id: 'hosting.content.enabled-for.compatibility-unknown-warning',
		defaultMessage:
			"We couldn't determine whether this content works on the server, for players, or both.",
	},
	clientOnlyOnServer: {
		id: 'hosting.content.enabled-for.client-only-on-server-warning',
		defaultMessage:
			'This client-only content is enabled on the server and may prevent the server from starting.',
	},
	serverOnlyForPlayers: {
		id: 'hosting.content.enabled-for.server-only-for-players-warning',
		defaultMessage:
			'This server-only content is included for players and may cause issues when they launch the game.',
	},
})

const DISTANT_HORIZONS = 'uCdwusMi'

export interface Sides {
	readonly server: boolean
	readonly player: boolean
	/** The side that can't change, and why. */
	readonly locked: { readonly side: ContentSide; readonly reason: MessageDescriptor } | null
	/** What may go wrong with the file enabled as it is. */
	readonly warning: MessageDescriptor | null
}

const isIncompatible = (entry: ContentEntry, side: ContentSide) =>
	environmentOf(entry) === (side === 'server' ? 'client' : 'server')

const isRequired = ({ project }: ContentEntry, side: ContentSide) =>
	(side === 'server' ? project?.serverSide : project?.clientSide) === 'required'

/** Where a server's file runs: the server, its players, or both. */
export const sidesOf = (entry: ContentEntry): Sides | undefined => {
	const kept = entry.row.server
	const on = enabledSides(entry)
	if (kept === undefined || on === undefined) return undefined
	const playerOnly = isPlayerOnly(entry)
	const { server, player } = on
	const warning = () => {
		if (playerOnly) return null
		if (server && kept.server_override) return commonMessages.clientRetainedWarning
		if (server && isIncompatible(entry, 'server')) return messages.clientOnlyOnServer
		if (player && isIncompatible(entry, 'player')) return messages.serverOnlyForPlayers
		return environmentOf(entry) === undefined ? messages.unknownEnvironment : null
	}
	return {
		server,
		player,
		// Turning on the server side places a client-only file of the pack, which players always get.
		locked: !kept.installed
			? { side: 'player', reason: messages.notInstalledLock }
			: playerOnly
				? {
						side: 'server',
						reason: entry.type === 'resourcepack' ? messages.resourcePackLock : messages.shaderLock,
					}
				: null,
		warning: warning(),
	}
}

/** Whether a file is on, which a server's file is only while some side has it. */
export const isOn = (entry: ContentEntry) => {
	const sides = enabledSides(entry)
	return entry.row.enabled && (sides === undefined || sides.server || sides.player)
}

/** The sides to turn on again for a file that is on and that no side has. */
export const sidesToRestore = (entry: ContentEntry): ReadonlyArray<ContentSide> => {
	const fitting = (['server', 'player'] as const).filter(
		(side) => !(side === 'server' && isPlayerOnly(entry)) && !isIncompatible(entry, side),
	)
	return fitting.length > 0 ? fitting : ['player']
}

/** What to warn about before the side changes, or null when it is safe. */
export const sideWarning = (entry: ContentEntry, side: ContentSide, enabled: boolean) => {
	if (enabled && side === 'server' && entry.project?.id === DISTANT_HORIZONS) return 'performance'
	if (enabled) return isIncompatible(entry, side) ? 'incompatible' : null
	return isRequired(entry, side) ? 'required' : null
}
