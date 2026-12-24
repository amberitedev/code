import { LinkedModpackInfo } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ConfirmInstallation } from '../../installation/ConfirmInstallation.ts'
import { InstallModpackOver } from '../../installation/modpack.ts'
import type { ActionFailed } from '../../playing/commands.ts'
import { AppRoute } from '../../routes.ts'
import { ManagedCard } from './ManagedCard.ts'
import { ManagedContentModal } from './ManagedContentModal.ts'
import { SwitchVersionModal } from './SwitchVersionModal.ts'

const messages = defineMessages({
	modpackContent: { id: 'content.managed-card.modpack-content', defaultMessage: 'Modpack content' },
	switchVersion: { id: 'content.managed-card.switch-version', defaultMessage: 'Switch version' },
	updating: { id: 'content.managed-card.updating', defaultMessage: 'Updating...' },
	failed: { id: 'content.managed-card.failed', defaultMessage: 'Could not change the modpack' },
	onCore: {
		id: 'content.managed-card.update-on-core',
		defaultMessage: "Update this server's modpack from the Core's own computer.",
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedSwitch: {},
	ClosedVersions: {},
	PickedVersion: { versionId: Schema.String, older: Schema.Boolean },
	Confirmed: {},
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
 * The modpack an instance follows, above its own content: what it brings, its version, and
 * switching to another.
 */
export const LinkedModpackCard = Html.component({
	name: 'LinkedModpackCard',
	props: Schema.Struct({
		where: Where,
		instanceId: Schema.String,
		/** The instance's name, which its backups are named after. */
		name: Schema.String,
		linked: LinkedModpackInfo,
		/** The instance installs or updates, so nothing here can be used. */
		updating: Schema.Boolean,
		canSwitch: Schema.Boolean,
	}),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		choosing: Schema.Boolean,
		/** The version to install, once confirmed. */
		chosen: Schema.NullOr(Schema.Struct({ versionId: Schema.String, older: Schema.Boolean })),
	}),
	message: Message,
	events: LinkedModpackCardEvents,
	reads: { intl: I18n },
	queries: {
		content: {
			query: LinkedModpackContent,
			args: ({ props: { where, instanceId, updating } }) =>
				updating ? undefined : { where, instanceId },
		},
	},
})
	.make({
		init: () => ({ viewing: false, choosing: false, chosen: null }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedSwitch: ($) => $.evolve({ choosing: true }),
			ClosedVersions: ($) => $.evolve({ choosing: false }),
			PickedVersion: ($, { versionId, older }) =>
				$.evolve({ choosing: false, chosen: { versionId, older } }),
			Cancelled: ($) => $.evolve({ chosen: null }),
			Confirmed: ($) => {
				const { linked, where, instanceId, updating } = $.props
				const { chosen } = $.model
				const next = $.evolve({ chosen: null })
				return chosen === null || updating
					? next
					: next.run(
							InstallModpackOver.make({
								where,
								instanceId,
								location: {
									_tag: 'FromVersionId',
									projectId: linked.project.id,
									versionId: chosen.versionId,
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
			const { linked, updating, canSwitch, instanceId, where } = h.props
			const { project, version } = linked
			const search =
				where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
			const projectHref = AppRoute.Description.href({ params: { id: project.id }, search })
			const busy = updating || h.isRunning(InstallModpackOver)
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
					installing: updating,
					disabled: busy,
					onView: Message.ClickedView(),
					onSettings: Message.ClickedSettings(),
					...(canSwitch && version !== null
						? {
								action: {
									label: intl.formatMessage(busy ? messages.updating : messages.switchVersion),
									icon: ArrowLeftRightIcon,
									onClick: Message.ClickedSwitch(),
									running: busy,
									refused: onCore ? intl.formatMessage(messages.onCore) : undefined,
								},
							}
						: {}),
				}),
				SwitchVersionModal(h, {
					key: 'versions',
					props: {
						where,
						instanceId,
						target: model.choosing
							? {
									path: null,
									projectId: project.id,
									versionId: version?.id ?? '',
									...(linked.update_version_id === null
										? {}
										: { initialVersionId: linked.update_version_id }),
									title: project.title,
									iconUrl: project.iconUrl ?? null,
									// Unused for a modpack, whose every version is offered.
									gameVersion: '',
									loader: null,
								}
							: null,
					},
					onEmit: {
						Closed: () => Message.ClosedVersions(),
						PickedPack: ({ versionId, older }) => Message.PickedVersion({ versionId, older }),
					},
				}),
				ConfirmInstallation(h, {
					key: 'confirm',
					props: {
						action: model.chosen === null ? null : model.chosen.older ? 'downgrade' : 'update',
						of:
							where._tag === 'Core'
								? { _tag: 'Server', coreId: where.coreId, serverId: instanceId }
								: { _tag: 'Instance', instanceId, name: h.props.name },
						packTitle: project.title,
						followsInstance: false,
						shiftSkips: false,
					},
					onEmit: {
						Confirmed: () => Message.Confirmed(),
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
	.pipe(Component.provide(Layer.mergeAll(LinkedModpackContent.layer, InstallModpackOver.layer)))
