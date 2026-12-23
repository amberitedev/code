import { LinkedModpackInfo } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ConfirmInstallation, InstallationAction } from '../../installation/ConfirmInstallation.ts'
import { InstallModpackOver, UnlinkModpack } from '../../installation/modpack.ts'
import type { ActionFailed } from '../../playing/commands.ts'
import { AppRoute } from '../../routes.ts'
import { ManagedCard } from './ManagedCard.ts'
import { ManagedContentModal } from './ManagedContentModal.ts'

const messages = defineMessages({
	modpackContent: { id: 'content.managed-card.modpack-content', defaultMessage: 'Modpack content' },
	updateAvailable: {
		id: 'content.managed-card.update-available',
		defaultMessage: 'Update available',
	},
	unlinkHeader: { id: 'content.confirm-unlink.header', defaultMessage: 'Unlink modpack' },
	failed: { id: 'content.managed-card.failed', defaultMessage: 'Could not change the modpack' },
	onCore: {
		id: 'content.managed-card.update-on-core',
		defaultMessage: "Update this server's modpack from the Core's own computer.",
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedUnlink: {},
	ClickedUpdate: { older: Schema.Boolean },
	Confirmed: { action: InstallationAction },
	Cancelled: {},
	ClickedSettings: {},
	Done: {},
	Failed: { reason: Schema.String },
})

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: ({ reason }: ActionFailed) => Message.Failed({ reason }),
})

const LinkedModpackCardEvents = UiSchema.TaggedEnum({ OpenedInstallation: {} })

/**
 * The modpack an instance follows, above its own content: what it brings, its version, its update,
 * and unlinking it.
 */
export const LinkedModpackCard = Html.component({
	name: 'LinkedModpackCard',
	props: Schema.Struct({
		where: Where,
		instanceId: Schema.String,
		/** The instance's name, which its backups are named after. */
		name: Schema.String,
		linked: LinkedModpackInfo,
		readOnly: Schema.Boolean,
		/** Whether the page can open the installation settings. */
		settings: Schema.Boolean,
	}),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		asking: Schema.NullOr(InstallationAction),
	}),
	message: Message,
	events: LinkedModpackCardEvents,
	reads: { intl: I18n },
	queries: {
		content: {
			query: LinkedModpackContent,
			args: ({ props: { where, instanceId } }) => ({ where, instanceId }),
		},
	},
})
	.make({
		init: () => ({ viewing: false, asking: null }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedUnlink: ($) => $.evolve({ asking: 'unlink' }),
			ClickedUpdate: ($, { older }) => $.evolve({ asking: older ? 'downgrade' : 'update' }),
			Cancelled: ($) => $.evolve({ asking: null }),
			Confirmed: ($, { action }) => {
				const { linked, where, instanceId, readOnly } = $.props
				const next = $.evolve({ asking: null })
				if (readOnly) return next
				if (action === 'unlink')
					return next.run(UnlinkModpack.make({ where, instanceId }).pipe(done))
				return linked.update_version_id === null
					? next
					: next.run(
							InstallModpackOver.make({
								where,
								instanceId,
								location: {
									_tag: 'FromVersionId',
									projectId: linked.project.id,
									versionId: linked.update_version_id,
									title: linked.project.title,
									iconUrl: linked.project.iconUrl ?? null,
								},
								reset: false,
							}).pipe(done),
						)
			},
			ClickedSettings: ($) => $.emit(LinkedModpackCardEvents.OpenedInstallation()),
			Done: ($) => $.model,
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const { linked, readOnly, instanceId, where } = h.props
			const { project, version } = linked
			const search =
				where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
			const projectHref = AppRoute.Description.href({ params: { id: project.id }, search })
			const busy = h.isRunning(UnlinkModpack) || h.isRunning(InstallModpackOver)
			const next = linked.update_version
			const older =
				next !== null &&
				version !== null &&
				DateTime.isLessThan(next.datePublished, version.datePublished)
			const onCore = where._tag === 'Core'
			return h.div.class('contents').children(
				ManagedCard(h, {
					intl,
					title: intl.formatMessage(messages.modpackContent),
					manager: { name: project.title, iconUrl: project.iconUrl ?? null, href: projectHref },
					content: h.queries.content,
					...(version === null
						? {}
						: {
								version: {
									number: version.versionNumber,
									href: AppRoute.Version.href({
										params: { id: project.id, version: version.id },
										search,
									}),
								},
								updatedAt: version.datePublished,
							}),
					disabled: busy,
					onView: Message.ClickedView(),
					onSettings: h.props.settings ? Message.ClickedSettings() : undefined,
					...(linked.has_update && !readOnly
						? {
								action: {
									label: intl.formatMessage(messages.updateAvailable),
									icon: DownloadIcon,
									onClick: Message.ClickedUpdate({ older }),
									running: h.isRunning(InstallModpackOver),
									refused: onCore ? intl.formatMessage(messages.onCore) : undefined,
								},
							}
						: {}),
					menu: readOnly
						? []
						: [
								{
									label: intl.formatMessage(messages.unlinkHeader),
									icon: UnlinkIcon,
									onClick: Message.ClickedUnlink(),
								},
							],
				}),
				ConfirmInstallation(h, {
					key: 'confirm',
					props: {
						action: model.asking,
						of:
							where._tag === 'Core'
								? { _tag: 'Server', coreId: where.coreId, serverId: instanceId }
								: { _tag: 'Instance', instanceId, name: h.props.name },
						packTitle: project.title,
						followsInstance: false,
						shiftSkips: false,
					},
					onEmit: {
						Confirmed: ({ action }) => Message.Confirmed({ action }),
						Cancelled: () => Message.Cancelled(),
					},
				}),
				ManagedContentModal(h, {
					key: 'view',
					props: {
						open: model.viewing,
						source: { _tag: 'Modpack', where, instanceId },
						title: intl.formatMessage(messages.modpackContent),
						sourceName: project.title,
						sourceIconUrl: project.iconUrl ?? null,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(LinkedModpackContent.layer, UnlinkModpack.layer, InstallModpackOver.layer),
		),
	)
