import { LinkedModpack } from '@amberite/client-runtime/queries/content/InstanceContent'
import type { Server } from '@amberite/contracts/core'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ContentChange } from '../../../installation/IncompatibleContentModal.ts'
import {
	Installation,
	InstallationSettings,
	type InstalledPack,
} from '../../../installation/InstallationSettings.ts'
import { UnlinkModpack } from '../../../installation/modpack.ts'
import type { ActionFailed } from '../../../playing/commands.ts'
import { AppRoute } from '../../../routes.ts'
import { ChangeInstallation, RepairServer } from '../../installCommands.ts'
import { PageEvents, pageProps, toast } from './calls.ts'

const messages = defineMessages({
	saveFailed: {
		id: 'hosting.loader.failed-to-save-settings',
		defaultMessage: 'Failed to save installation settings',
	},
	repaired: { id: 'hosting.loader.repair-started-title', defaultMessage: 'Repair completed' },
	repairedText: {
		id: 'hosting.loader.repair-started-text',
		defaultMessage: 'Your server installation has been repaired.',
	},
	repairFailed: {
		id: 'hosting.loader.failed-to-repair',
		defaultMessage: 'Failed to repair server',
	},
	unlinkFailed: {
		id: 'hosting.loader.failed-to-unlink',
		defaultMessage: 'Failed to unlink modpack',
	},
})

const Failure = Schema.Literals(['saveFailed', 'repairFailed', 'unlinkFailed'])

const Message = UiSchema.TaggedEnum({
	Saved: { installation: Installation, content: ContentChange },
	Installed: {},
	ClickedRepair: {},
	Repaired: {},
	ClickedUnlink: {},
	Unlinked: {},
	Failed: { what: Failure, reason: Schema.String },
})

const failed =
	(what: typeof Failure.Type) =>
	({ reason }: ActionFailed) =>
		Message.Failed({ what, reason })

const serverArgs = ({
	coreId,
	coreName,
	server,
}: {
	readonly coreId: string
	readonly coreName: string
	readonly server: Server
}) => ({ coreId, coreName, serverId: server.serverId })

const isUp = ({ power }: Server) =>
	power === 'running' || power === 'starting' || power === 'stopping'

/** The Installation page of a server's settings. */
export const ServerInstallationSettings = Html.component({
	name: 'ServerInstallationSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({}),
	message: Message,
	events: PageEvents,
	reads: { intl: I18n },
	queries: {
		modpack: {
			query: LinkedModpack,
			args: ({ props: { coreId, coreName, server } }) =>
				server.upstream === null
					? undefined
					: {
							where: { _tag: 'Core', coreId, name: coreName } as const,
							instanceId: server.serverId,
						},
		},
	},
})
	.make({
		init: () => ({}),
		update: ($, message) =>
			Message.match(message, {
				Saved: ({ installation, content }) =>
					$.run(
						ChangeInstallation.make({ ...serverArgs($.props), installation, content }).pipe(
							Command.match({
								onSuccess: () => Message.Installed(),
								onFailure: failed('saveFailed'),
							}),
						),
					),
				Installed: () => $.emit(PageEvents.Closed()),
				ClickedRepair: () => {
					const { server } = $.props
					const { loader, gameVersion, loaderVersion } = server
					const followsPack =
						server.upstream !== null ||
						server.uploadedModpack !== null ||
						server.linkedInstance !== null
					return $.run(
						RepairServer.make({
							...serverArgs($.props),
							loaderOnly:
								followsPack || loader === null || gameVersion === null
									? null
									: { loader, gameVersion, loaderVersion },
						}).pipe(
							Command.match({
								onSuccess: () => Message.Repaired(),
								onFailure: failed('repairFailed'),
							}),
						),
					)
				},
				Repaired: () => {
					const t = $.reads.intl.formatMessage
					return $.send(
						Notifications,
						toast('success', t(messages.repaired), t(messages.repairedText)),
					)
				},
				ClickedUnlink: () => {
					const { coreId, coreName, serverId } = serverArgs($.props)
					return $.run(
						UnlinkModpack.make({
							where: { _tag: 'Core', coreId, name: coreName } as const,
							instanceId: serverId,
						}).pipe(
							Command.match({
								onSuccess: () => Message.Unlinked(),
								onFailure: failed('unlinkFailed'),
							}),
						),
					)
				},
				Unlinked: () => $.model,
				Failed: ({ what, reason }) =>
					$.send(Notifications, toast('error', $.reads.intl.formatMessage(messages[what]), reason)),
			}),
		view: (h) => {
			const { coreId, server } = h.props
			const { serverId } = server
			const linked = AsyncResult.isSuccess(h.queries.modpack) ? h.queries.modpack.value : null
			const none = { iconUrl: null, link: null, filename: null, versionNumber: null, owner: null }
			const pack = (): InstalledPack | null => {
				if (server.linkedInstance !== null)
					return {
						...none,
						kind: 'instance',
						title: server.linkedInstance.name,
						link: AppRoute.InstanceContent.href({ params: { id: server.linkedInstance.id } }),
					}
				if (server.uploadedModpack !== null)
					return {
						...none,
						kind: 'file',
						title: server.uploadedModpack.name ?? server.name,
						versionNumber: server.uploadedModpack.versionNumber,
					}
				if (server.upstream === null) return null
				return linked === null
					? { ...none, kind: 'modrinth', title: null }
					: {
							kind: 'modrinth',
							title: linked.project.title,
							iconUrl: linked.project.iconUrl ?? null,
							link: AppRoute.Description.href({
								params: { id: linked.project.id },
								search: { i: serverId, core: coreId },
							}),
							filename: null,
							versionNumber: linked.version?.versionNumber ?? null,
							owner:
								linked.owner === null
									? null
									: {
											id: linked.owner.id,
											name: linked.owner.name,
											iconUrl: linked.owner.avatar_url,
											type: linked.owner.type,
										},
						}
			}
			const up = isUp(server)
			return InstallationSettings(h, {
				props: {
					of: { _tag: 'Server', coreId, serverId },
					installed: {
						loader: server.loader,
						gameVersion: server.gameVersion,
						loaderVersion: server.loaderVersion,
					},
					pack: pack(),
					managed: false,
					busy: server.installing || up,
					busyMessage: up ? 'Stop the server first.' : null,
					packLocked: null,
					running: h.isRunning(ChangeInstallation)
						? 'save'
						: h.isRunning(RepairServer)
							? 'repair'
							: h.isRunning(UnlinkModpack)
								? 'unlink'
								: null,
				},
				onEmit: {
					Saved: ({ installation, content }) => Message.Saved({ installation, content }),
					Repaired: () => Message.ClickedRepair(),
					Reinstalled: () => undefined,
					Unlinked: () => Message.ClickedUnlink(),
					ChangeVersion: () => undefined,
					Reset: () => undefined,
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LinkedModpack.layer,
				ChangeInstallation.layer,
				RepairServer.layer,
				UnlinkModpack.layer,
			),
		),
	)
