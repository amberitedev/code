import { LinkedModpack } from '@amberite/client-runtime/queries/content/InstanceContent'
import { ServerBackups } from '@amberite/client-runtime/servers'
import type { Server } from '@amberite/contracts/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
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
import { ChangeInstallation, Repair, RepairServer, UnlinkInstance } from '../../installCommands.ts'
import { ServerModpackUploadModal } from '../ServerModpackUploadModal.ts'
import { ServerSetupModal } from '../ServerSetupModal.ts'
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
	resetTitle: { id: 'hosting.loader.reset-server', defaultMessage: 'Reset server' },
	resetDescription: {
		id: 'server.settings.reset-description',
		defaultMessage:
			'Sets your server up again with the loader, version or modpack you pick. Your worlds and files stay on the server, and invited players keep their access.',
	},
	unlinkFailed: {
		id: 'hosting.loader.failed-to-unlink',
		defaultMessage: 'Failed to unlink modpack',
	},
})

const Failure = Schema.Literals(['saveFailed', 'repairFailed', 'unlinkFailed'])

const Upload = Schema.NullOr(Schema.Literals(['change', 'reinstall']))

const Message = UiSchema.TaggedEnum({
	Saved: { installation: Installation, content: ContentChange },
	Installed: {},
	ClickedRepair: {},
	Repaired: {},
	ClickedUnlink: {},
	Unlinked: {},
	OpenedSetup: { open: Schema.Boolean },
	OpenedUpload: { upload: Upload },
	StartedInstall: {},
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
	model: Schema.Struct({ settingUp: Schema.Boolean, upload: Upload }),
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
		backups: {
			query: ServerBackups,
			args: ({ props: { coreId, server } }) => ({ coreId, serverId: server.serverId }),
		},
	},
})
	.make({
		init: () => ({ settingUp: false, upload: null }),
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
					const { linkedInstance: linked, loader, gameVersion, loaderVersion } = server
					const pack = server.upstream !== null || server.uploadedModpack !== null
					const installation =
						loader === null || gameVersion === null ? null : { loader, gameVersion, loaderVersion }
					return $.run(
						RepairServer.make({
							...serverArgs($.props),
							repair:
								linked !== null
									? Repair.cases.Instance.make({ linked, installation })
									: pack || installation === null
										? Repair.cases.Pack.make({})
										: Repair.cases.Loader.make({ installation }),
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
					const { linkedInstance } = $.props.server
					return linkedInstance === null
						? $.run(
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
						: $.run(
								UnlinkInstance.make({
									coreId,
									coreName,
									serverId,
									state: linkedInstance.state,
								}).pipe(
									Command.match({
										onSuccess: () => Message.Unlinked(),
										onFailure: failed('unlinkFailed'),
									}),
								),
							)
				},
				Unlinked: () => $.model,
				OpenedSetup: ({ open }) => $.evolve({ settingUp: open }),
				OpenedUpload: ({ upload }) => $.evolve({ upload }),
				StartedInstall: () => $.emit(PageEvents.Closed()),
				Failed: ({ what, reason }) =>
					$.send(Notifications, toast('error', $.reads.intl.formatMessage(messages[what]), reason)),
			}),
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { coreId, coreName, server } = h.props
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
			const running = h.isRunning(ChangeInstallation)
				? 'save'
				: h.isRunning(RepairServer)
					? 'repair'
					: h.isRunning(UnlinkModpack) || h.isRunning(UnlinkInstance)
						? 'unlink'
						: null
			const operations = AsyncResult.isSuccess(h.queries.backups)
				? h.queries.backups.value.activeOperations
				: []
			const started = (type: (typeof operations)[number]['operationType']) =>
				operations.some((each) => each.operationType === type && each.startedAt !== null)
			const why = server.installing
				? 'Server is installing'
				: started('create')
					? 'Backup creation in progress'
					: started('restore')
						? 'Backup restore in progress'
						: up
							? 'Stop the server first.'
							: null
			return InstallationSettings(h, {
				props: {
					of: { _tag: 'Server', coreId, serverId },
					installed: {
						loader: server.loader,
						gameVersion: server.gameVersion,
						loaderVersion: server.loaderVersion,
					},
					pack: pack(),
					loading: server.upstream !== null && AsyncResult.isInitial(h.queries.modpack),
					managed: false,
					busy: why !== null,
					busyMessage: why,
					running,
				},
				onEmit: {
					Saved: ({ installation, content }) => Message.Saved({ installation, content }),
					Repaired: () => Message.ClickedRepair(),
					Reinstalled: () => Message.OpenedUpload({ upload: 'reinstall' }),
					Unlinked: () => Message.ClickedUnlink(),
					ChangeVersion: () => Message.OpenedUpload({ upload: 'change' }),
					Reset: () => Message.OpenedSetup({ open: true }),
				},
				slots: {
					extra: h.section.class('flex flex-col gap-2.5').children(
						h.h2.class('m-0 text-lg font-semibold text-contrast').children(t(messages.resetTitle)),
						h.div.children(
							HoverTip(h, {
								key: 'reset',
								text: why ?? undefined,
								labelled: false,
								trigger: Button(h, {
									type: 'colored',
									color: 'red',
									disabled: why !== null || running !== null,
								})
									.on('click', Message.OpenedSetup({ open: true }))
									.children(
										RotateCounterClockwiseIcon(h).class('size-5').attr('aria-hidden', 'true'),
										t(commonMessages.resetServerButton),
									),
							}),
						),
						h.span.class('text-primary').children(t(messages.resetDescription)),
						ServerSetupModal(h, {
							key: 'setup',
							props: { open: model.settingUp, coreId, coreName, server },
							onEmit: {
								Done: () => Message.StartedInstall(),
								Closed: () => Message.OpenedSetup({ open: false }),
							},
						}),
						ServerModpackUploadModal(h, {
							key: 'upload',
							props: { open: model.upload, coreId, serverId },
							onEmit: {
								Uploaded: () => Message.StartedInstall(),
								Closed: () => Message.OpenedUpload({ upload: null }),
							},
						}),
					),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LinkedModpack.layer,
				ServerBackups.layer,
				ChangeInstallation.layer,
				RepairServer.layer,
				UnlinkModpack.layer,
				UnlinkInstance.layer,
			),
		),
	)
