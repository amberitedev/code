import type { Action } from '@amberite/contracts/core'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type MessageDescriptor, type VIntl } from '@amberite/ui/composables/i18n'
import type { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	serverCreated: { id: 'servers.audit-log.event.server-created', defaultMessage: 'Created server' },
	serverStarted: { id: 'servers.audit-log.event.server-started', defaultMessage: 'Started server' },
	serverStopped: { id: 'servers.audit-log.event.server-stopped', defaultMessage: 'Stopped server' },
	serverRestarted: {
		id: 'servers.audit-log.event.server-restarted',
		defaultMessage: 'Restarted server',
	},
	serverKilled: { id: 'servers.audit-log.event.server-killed', defaultMessage: 'Killed server' },
	settingsChanged: {
		id: 'servers.audit-log.event.settings-changed',
		defaultMessage: 'Changed server settings',
	},
	contentChanged: {
		id: 'servers.audit-log.event.content-changed',
		defaultMessage: 'Changed content',
	},
	worldDownloaded: {
		id: 'servers.audit-log.event.world-downloaded',
		defaultMessage: 'Downloaded world',
	},
	eulaAccepted: {
		id: 'servers.audit-log.event.eula-accepted',
		defaultMessage: 'Accepted the Minecraft EULA',
	},
	commandExecuted: {
		id: 'servers.audit-log.event.console-command-executed',
		defaultMessage: 'Ran console command <command></command>',
	},
	backupCreated: {
		id: 'servers.audit-log.event.backup-created',
		defaultMessage: 'Created backup <backup></backup>',
	},
	backupRestored: {
		id: 'servers.audit-log.event.backup-restored',
		defaultMessage: 'Restored backup <backup></backup>',
	},
	backupDeleted: {
		id: 'servers.audit-log.event.backup-deleted',
		defaultMessage: 'Deleted backup <backup></backup>',
	},
	backupDownloaded: {
		id: 'servers.audit-log.event.backup-downloaded',
		defaultMessage: 'Downloaded backup <backup></backup>',
	},
	unnamedBackupCreated: {
		id: 'servers.audit-log.event.backup-created-fallback',
		defaultMessage: 'Created backup',
	},
	unnamedBackupRestored: {
		id: 'servers.audit-log.event.backup-restored-fallback',
		defaultMessage: 'Restored backup',
	},
	unnamedBackupRenamed: {
		id: 'servers.audit-log.event.backup-renamed-fallback',
		defaultMessage: 'Renamed backup',
	},
	unnamedBackupDeleted: {
		id: 'servers.audit-log.event.backup-deleted-fallback',
		defaultMessage: 'Deleted backup',
	},
	unnamedBackupDownloaded: {
		id: 'servers.audit-log.event.backup-downloaded-fallback',
		defaultMessage: 'Downloaded backup',
	},
	whitelistTurnedOn: {
		id: 'servers.audit-log.event.whitelist-turned-on',
		defaultMessage: 'Turned on the whitelist',
	},
	whitelistTurnedOff: {
		id: 'servers.audit-log.event.whitelist-turned-off',
		defaultMessage: 'Turned off the whitelist',
	},
	playerAllowed: {
		id: 'servers.audit-log.event.player-allowed',
		defaultMessage: 'Added <player></player> to the whitelist',
	},
	playerDisallowed: {
		id: 'servers.audit-log.event.player-disallowed',
		defaultMessage: 'Revoked access for <player></player>',
	},
	playerBanned: {
		id: 'servers.audit-log.event.player-banned',
		defaultMessage: 'Banned <player></player>',
	},
	playerUnbanned: {
		id: 'servers.audit-log.event.player-unbanned',
		defaultMessage: 'Unbanned <player></player>',
	},
	operatorAdded: {
		id: 'servers.audit-log.event.operator-added',
		defaultMessage: 'Made <player></player> an operator',
	},
	operatorRemoved: {
		id: 'servers.audit-log.event.operator-removed',
		defaultMessage: 'Removed <player></player> as an operator',
	},
	unknown: { id: 'servers.audit-log.event.unknown', defaultMessage: 'Unknown event' },
	namedServerCreated: {
		id: 'servers.audit-log.event.named-server-created',
		defaultMessage: 'Created {server}',
	},
	namedServerStarted: {
		id: 'servers.audit-log.event.named-server-started',
		defaultMessage: 'Started {server}',
	},
	namedServerStopped: {
		id: 'servers.audit-log.event.named-server-stopped',
		defaultMessage: 'Stopped {server}',
	},
	namedServerRestarted: {
		id: 'servers.audit-log.event.named-server-restarted',
		defaultMessage: 'Restarted {server}',
	},
	namedServerKilled: {
		id: 'servers.audit-log.event.named-server-killed',
		defaultMessage: 'Killed {server}',
	},
	onServer: { id: 'servers.audit-log.event.on-server', defaultMessage: 'on {server}' },
})

/** What happens to the server as a whole, which names it in place of "server". */
const ofServer = {
	ServerCreated: [messages.serverCreated, messages.namedServerCreated],
	ServerStarted: [messages.serverStarted, messages.namedServerStarted],
	ServerStopped: [messages.serverStopped, messages.namedServerStopped],
	ServerRestarted: [messages.serverRestarted, messages.namedServerRestarted],
	ServerKilled: [messages.serverKilled, messages.namedServerKilled],
} as const

const cut = 'max-w-full min-w-0 break-words @[800px]:truncate'

/**
 * What an entry of the activity log says, as Modrinth's `access/events` word it: one line in the
 * table, wrapped in a card. A Core names a backup by its id only, so `backups` gives the name of one
 * that still exists.
 */
export const activityEvent = <M>(
	h: Html.H<M>,
	{
		key,
		action,
		serverId,
		backups,
		intl,
		server,
	}: {
		readonly key: string
		readonly action: Action
		readonly serverId: string
		readonly backups: ReadonlyMap<string, string>
		readonly intl: VIntl
		/** The server's name, to say which one it was. */
		readonly server?: string | undefined
	},
) => {
	const words = (message: MessageDescriptor) => intl.formatMessage(message)
	/** A tooltip saying all of `text` while the table cuts it off. */
	const whole = (text: string) => ({ key: `${key}-text`, text, truncated: true })
	const backup = (id: string, named: MessageDescriptor, unnamed: MessageDescriptor) => {
		const name = backups.get(id)
		return name === undefined
			? words(unnamed)
			: IntlFormatted(h, {
					intl,
					messageId: named,
					tags: {
						backup: () =>
							Tooltip(h, {
								...whole(name),
								trigger: h.a
									.attr('href', AppRoute.ServerManageBackups.href({ params: { id: serverId } }))
									.class(cut, 'font-medium text-contrast hover:underline')
									.children(name),
							}),
					},
				})
	}
	const player = (name: string, message: MessageDescriptor) =>
		IntlFormatted(h, {
			intl,
			messageId: message,
			tags: {
				player: () =>
					Tooltip(h, {
						...whole(name),
						trigger: h.a.class(cut, 'cursor-default font-medium text-contrast').children(name),
					}),
			},
		})
	const content = () => {
		switch (action._tag) {
			case 'ServerCreated':
			case 'ServerStarted':
			case 'ServerStopped':
			case 'ServerRestarted':
			case 'ServerKilled': {
				const [alone, named] = ofServer[action._tag]
				return server === undefined ? words(alone) : intl.formatMessage(named, { server })
			}
			case 'SettingsChanged':
				return words(messages.settingsChanged)
			case 'ContentChanged':
				return words(messages.contentChanged)
			case 'WorldDownloaded':
				return words(messages.worldDownloaded)
			case 'EulaAccepted':
				return words(messages.eulaAccepted)
			case 'ConsoleCommandExecuted':
				return IntlFormatted(h, {
					intl,
					messageId: messages.commandExecuted,
					tags: {
						command: () =>
							Tooltip(h, {
								...whole(action.command),
								trigger: h.a
									.class(cut, 'cursor-default font-mono font-medium text-contrast')
									.children(action.command),
							}),
					},
				})
			case 'BackupCreated':
				return backup(action.id, messages.backupCreated, messages.unnamedBackupCreated)
			case 'BackupRestored':
				return backup(action.id, messages.backupRestored, messages.unnamedBackupRestored)
			case 'BackupDeleted':
				return backup(action.id, messages.backupDeleted, messages.unnamedBackupDeleted)
			case 'BackupDownloaded':
				return backup(action.id, messages.backupDownloaded, messages.unnamedBackupDownloaded)
			case 'BackupRenamed':
				return words(messages.unnamedBackupRenamed)
			case 'WhitelistTurnedOn':
				return words(messages.whitelistTurnedOn)
			case 'WhitelistTurnedOff':
				return words(messages.whitelistTurnedOff)
			case 'PlayerAllowed':
				return player(action.name, messages.playerAllowed)
			case 'PlayerDisallowed':
				return player(action.name, messages.playerDisallowed)
			case 'PlayerBanned':
				return player(action.name, messages.playerBanned)
			case 'PlayerUnbanned':
				return player(action.name, messages.playerUnbanned)
			case 'OperatorAdded':
				return player(action.name, messages.operatorAdded)
			case 'OperatorRemoved':
				return player(action.name, messages.operatorRemoved)
			// `ListActivity` lists what people did, so the rest never reach a server's log.
			default:
				return [
					h.span.class('text-secondary').children(words(messages.unknown)),
					h.span.class(cut, 'font-mono text-secondary').children(action._tag),
				]
		}
	}
	return h.div
		.class('min-w-0 text-primary')
		.children(
			h.span
				.class(
					'inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1 align-middle leading-7 @[800px]:flex-nowrap @[800px]:whitespace-nowrap',
				)
				.children(
					content(),
					server !== undefined &&
						!(action._tag in ofServer) &&
						h.span.children(intl.formatMessage(messages.onServer, { server })),
				),
		)
}
