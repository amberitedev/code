import { LinkedModpack } from '@amberite/client-runtime/queries/content/InstanceContent'
import { Instance, PackLocation } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SwitchVersionModal } from '../../content/components/SwitchVersionModal.ts'
import { ConfirmInstallation } from '../../installation/ConfirmInstallation.ts'
import {
	Installation,
	InstallationSettings,
	type InstalledPack,
} from '../../installation/InstallationSettings.ts'
import { InstallModpackOver, PickModpackFile } from '../../installation/modpack.ts'
import { AppRoute } from '../../routes.ts'
import { RelinkShare } from '../../sharing/components/RelinkShare.ts'
import { UnlinkShare } from '../../sharing/components/UnlinkShare.ts'
import { type ActionFailed, EditInstance, RepairInstance } from '../commands.ts'

const messages = defineMessages({
	locked: {
		id: 'instance.settings.tabs.installation.locked',
		defaultMessage: 'Installation settings are unavailable while this instance is locked.',
	},
})

const Picked = Schema.Struct({
	versionId: Schema.String,
	/** What to ask before it installs, if anything. */
	ask: Schema.NullOr(Schema.Literals(['update', 'downgrade'])),
})

const Message = UiSchema.TaggedEnum({
	Saved: { installation: Installation },
	ClickedRepair: {},
	Repairing: {},
	ClickedReinstall: {},
	ClickedUnlink: {},
	ClickedChangeVersion: {},
	PickedFile: { path: Schema.NullOr(Schema.String), reset: Schema.Boolean },
	ClosedVersions: {},
	PickedVersion: Picked.fields,
	ConfirmedVersion: {},
	CancelledVersion: {},
	Done: {},
	Failed: { reason: Schema.String },
})

const InstanceInstallationEvents = UiSchema.TaggedEnum({
	/** An install started, which the download manager shows. */
	Started: {},
})

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: ({ reason }: ActionFailed) => Message.Failed({ reason }),
})

const isMember = ({ sharedInstance }: Instance) => sharedInstance?.role === 'member'

/** Where the instance's Modrinth pack is, when it has one. */
const packOf = ({ link }: Instance) =>
	link?._tag === 'ModrinthModpack'
		? { projectId: link.projectId, versionId: link.versionId }
		: link?._tag === 'ServerProjectModpack'
			? { projectId: link.contentProjectId, versionId: link.contentVersionId }
			: link?._tag === 'SharedInstance' &&
				  link.modpackProjectId !== null &&
				  link.modpackVersionId !== null
				? { projectId: link.modpackProjectId, versionId: link.modpackVersionId }
				: null

/** The Installation page of an instance's settings. */
export const InstanceInstallation = Html.component({
	name: 'InstanceInstallation',
	props: Schema.Struct({ instance: Instance }),
	model: Schema.Struct({
		choosing: Schema.Boolean,
		chosen: Schema.NullOr(Picked),
	}),
	message: Message,
	events: InstanceInstallationEvents,
	reads: { intl: I18n },
	queries: {
		modpack: {
			query: LinkedModpack,
			args: ({ props: { instance } }) =>
				packOf(instance) === null
					? undefined
					: { where: { _tag: 'Local' } as const, instanceId: instance.id },
		},
	},
})
	.make({
		init: () => ({ choosing: false, chosen: null }),
		update: ($, message) => {
			const { instance } = $.props
			const install = (location: PackLocation, reset: boolean) =>
				InstallModpackOver.make({
					where: { _tag: 'Local' },
					instanceId: instance.id,
					location,
					reset,
				}).pipe(done)
			const modpack = (versionId: string) => {
				const linked = AsyncResult.isSuccess($.queries.modpack) ? $.queries.modpack.value : null
				return linked === null
					? null
					: PackLocation.cases.FromVersionId.make({
							projectId: linked.project.id,
							versionId,
							title: linked.project.title,
							iconUrl: linked.project.iconUrl ?? null,
						})
			}
			const pickFile = (reset: boolean) =>
				$.run(
					PickModpackFile.make().pipe(Command.map((path) => Message.PickedFile({ path, reset }))),
				)
			return Message.match(message, {
				Saved: ({ installation }) => {
					const { loader, gameVersion, loaderVersion } = installation
					return $.run(
						EditInstance.make({
							instanceId: instance.id,
							update: {
								...(loader === instance.loader ? {} : { loader }),
								...(gameVersion === instance.gameVersion ? {} : { gameVersion }),
								...(loaderVersion === instance.loaderVersion ? {} : { loaderVersion }),
							},
						}).pipe(done),
					)
				},
				ClickedRepair: () =>
					$.run(
						RepairInstance.make({ instanceId: instance.id }).pipe(
							Command.match({
								onSuccess: () => Message.Repairing(),
								onFailure: ({ reason }) => Message.Failed({ reason }),
							}),
						),
					),
				Repairing: () => $.emit(InstanceInstallationEvents.Started()),
				ClickedReinstall: () => {
					if (instance.link?._tag === 'ImportedModpack') return pickFile(true)
					const location = modpack(packOf(instance)?.versionId ?? '')
					return location === null ? $.model : $.run(install(location, true))
				},
				ClickedUnlink: () =>
					$.run(EditInstance.make({ instanceId: instance.id, update: { link: null } }).pipe(done)),
				ClickedChangeVersion: () =>
					instance.link?._tag === 'ImportedModpack'
						? pickFile(false)
						: $.evolve({ choosing: true }),
				PickedFile: ({ path, reset }) =>
					path === null
						? $.model
						: $.run(install(PackLocation.cases.FromFile.make({ path }), reset)),
				ClosedVersions: () => $.evolve({ choosing: false }),
				PickedVersion: ({ versionId, ask }) => {
					if (ask !== null) return $.evolve({ choosing: false, chosen: { versionId, ask } })
					const location = modpack(versionId)
					const next = $.evolve({ choosing: false })
					return location === null ? next : next.run(install(location, false))
				},
				ConfirmedVersion: () => {
					const location = $.model.chosen === null ? null : modpack($.model.chosen.versionId)
					const next = $.evolve({ chosen: null })
					return location === null ? next : next.run(install(location, false))
				},
				CancelledVersion: () => $.evolve({ chosen: null }),
				Done: () => $.model,
				Failed: ({ reason }) =>
					$.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
								text: reason,
								type: 'error',
							},
						}),
					),
			})
		},
		view: (h, { choosing, chosen }) => {
			const { instance } = h.props
			const { link } = instance
			const where = { _tag: 'Local' } as const
			const linked = AsyncResult.isSuccess(h.queries.modpack) ? h.queries.modpack.value : null
			const member = isMember(instance)
			const none = { iconUrl: null, link: null, filename: null, versionNumber: null, owner: null }
			const pack = (): InstalledPack | null => {
				if (link?._tag === 'ImportedModpack')
					return {
						...none,
						kind: 'file',
						title: link.name ?? instance.name,
						versionNumber: link.versionNumber,
						filename: link.filename,
					}
				const server = link?._tag === 'ServerProject' || link?._tag === 'ServerProjectModpack'
				if (packOf(instance) === null && !server && !member) return null
				const kind = member ? 'shared' : server ? 'project' : 'modrinth'
				return linked === null
					? { ...none, kind, title: null }
					: {
							...none,
							kind,
							title: linked.project.title,
							iconUrl: linked.project.iconUrl ?? null,
							link: AppRoute.Description.href({
								params: { id: linked.project.id },
								search: { i: instance.id },
							}),
							versionNumber: linked.version?.versionNumber ?? null,
						}
			}
			const busy = instance.contentLocked || instance.installStage !== 'installed'
			const of = { _tag: 'Instance', instanceId: instance.id, name: instance.name } as const
			return h.div.class('contents').children(
				InstallationSettings(h, {
					key: 'settings',
					props: {
						of,
						installed: {
							loader: instance.loader,
							gameVersion: instance.gameVersion,
							loaderVersion: instance.loaderVersion,
						},
						pack: pack(),
						loading: packOf(instance) !== null && AsyncResult.isInitial(h.queries.modpack),
						managed: member,
						busy,
						busyMessage: instance.contentLocked
							? h.reads.intl.formatMessage(messages.locked)
							: null,
						running: h.isRunning(RepairInstance)
							? 'repair'
							: h.isRunning(InstallModpackOver)
								? 'reinstall'
								: h.isRunning(EditInstance)
									? 'save'
									: null,
					},
					onEmit: {
						Saved: ({ installation }) => Message.Saved({ installation }),
						Repaired: () => Message.ClickedRepair(),
						Reinstalled: () => Message.ClickedReinstall(),
						Unlinked: () => Message.ClickedUnlink(),
						ChangeVersion: () => Message.ClickedChangeVersion(),
						Reset: () => undefined,
					},
					slots: {
						extra: h.div.class('contents').children(
							UnlinkShare(h, {
								key: 'unlink',
								props: {
									instance,
									busy: busy || h.isRunning(RepairInstance) || h.isRunning(InstallModpackOver),
								},
							}),
							RelinkShare(h, { key: 'relink', props: { instance } }),
						),
					},
				}),
				SwitchVersionModal(h, {
					key: 'versions',
					props: {
						where,
						instanceId: instance.id,
						target:
							!choosing || linked === null
								? null
								: {
										path: null,
										projectId: linked.project.id,
										versionId: linked.version?.id ?? '',
										title: linked.project.title,
										iconUrl: linked.project.iconUrl ?? null,
										projectType: 'modpack',
										gameVersion: instance.gameVersion,
										loader: instance.loader,
									},
						locked: false,
					},
					onEmit: {
						Closed: () => Message.ClosedVersions(),
						PickedPack: (picked) => Message.PickedVersion(picked),
					},
				}),
				ConfirmInstallation(h, {
					key: 'confirm-version',
					props: {
						action: chosen?.ask ?? null,
						of,
						packTitle: linked?.project.title ?? null,
						followsInstance: false,
						shiftSkips: false,
					},
					onEmit: {
						Confirmed: () => Message.ConfirmedVersion(),
						Cancelled: () => Message.CancelledVersion(),
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LinkedModpack.layer,
				EditInstance.layer,
				RepairInstance.layer,
				InstallModpackOver.layer,
				PickModpackFile.layer,
			),
		),
	)
