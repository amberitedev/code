import { LinkedModpackInfo } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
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
})

const Picked = Schema.Struct({
	versionId: Schema.String,
	/** What to ask before it installs, if anything. */
	ask: Schema.NullOr(Schema.Literals(['update', 'downgrade'])),
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedSwitch: {},
	ClosedVersions: {},
	PickedVersion: Picked.fields,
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

const install = (
	{
		where,
		instanceId,
		linked: { project },
	}: {
		readonly where: Where
		readonly instanceId: string
		readonly linked: LinkedModpackInfo
	},
	versionId: string,
) =>
	InstallModpackOver.make({
		where,
		instanceId,
		location: {
			_tag: 'FromVersionId',
			projectId: project.id,
			versionId,
			title: project.title,
			iconUrl: project.iconUrl ?? null,
		},
		reset: false,
	}).pipe(done)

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
		/** Why nothing can change now, for a reason the page already shows. */
		busy: Schema.optional(Schema.String),
		/** What the instance runs, which a version is checked against. */
		gameVersion: Schema.String,
		loader: Schema.String,
	}),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		choosing: Schema.Boolean,
		/** The version to install, once confirmed. */
		chosen: Schema.NullOr(Picked),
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
			PickedVersion: ($, { versionId, ask }) =>
				ask === null
					? $.evolve({ choosing: false }).run(install($.props, versionId))
					: $.evolve({ choosing: false, chosen: { versionId, ask } }),
			Cancelled: ($) => $.evolve({ chosen: null }),
			Confirmed: ($) => {
				const { chosen } = $.model
				const next = $.evolve({ chosen: null })
				return chosen === null || $.props.updating
					? next
					: next.run(install($.props, chosen.versionId))
			},
			ClickedSettings: ($) => $.emit(LinkedModpackCardEvents.OpenedInstallation()),
			Done: ($) => $.model,
			Failed: ($, { reason }) =>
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
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const { linked, updating, canSwitch, instanceId, where } = h.props
			const { project, version } = linked
			const search =
				where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
			const projectHref = AppRoute.Description.href({ params: { id: project.id }, search })
			const running = updating || h.isRunning(InstallModpackOver)
			const disabled = running || h.props.busy !== undefined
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
					disabled,
					onView: Message.ClickedView(),
					onSettings: Message.ClickedSettings(),
					...(canSwitch && version !== null
						? {
								action: {
									label: disabled
										? (h.props.busy ?? intl.formatMessage(messages.updating))
										: intl.formatMessage(messages.switchVersion),
									icon: ArrowLeftRightIcon,
									onClick: Message.ClickedSwitch(),
									running: disabled,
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
									projectType: 'modpack',
									gameVersion: h.props.gameVersion,
									loader: h.props.loader,
								}
							: null,
						locked: disabled,
						refused: h.props.busy,
					},
					onEmit: {
						Closed: () => Message.ClosedVersions(),
						PickedPack: (picked) => Message.PickedVersion(picked),
					},
				}),
				ConfirmInstallation(h, {
					key: 'confirm',
					props: {
						action: model.chosen?.ask ?? null,
						of: { _tag: 'Instance', instanceId, name: h.props.name },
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
						sides: where._tag === 'Core',
						refused: h.props.busy,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(LinkedModpackContent.layer, InstallModpackOver.layer)))
