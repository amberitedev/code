import { LinkedModpackInfo } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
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
import { MenuItem } from './ContentRow.ts'
import { ManagedContentModal } from './ManagedContentModal.ts'

const messages = defineMessages({
	modpackContent: { id: 'content.managed-card.modpack-content', defaultMessage: 'Modpack content' },
	viewContent: { id: 'content.managed-card.view-content', defaultMessage: 'View content' },
	moreActions: { id: 'content.managed-card.more-actions', defaultMessage: 'More actions' },
	providedBy: { id: 'content.managed-card.provided-by', defaultMessage: 'Provided by' },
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
	Done: {},
	Failed: { reason: Schema.String },
})

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: ({ reason }: ActionFailed) => Message.Failed({ reason }),
})

/**
 * The modpack an instance follows, above its own content: who provides it, its version, its
 * update, the files it brings, and unlinking it.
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
	}),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		asking: Schema.NullOr(InstallationAction),
	}),
	message: Message,
	reads: { intl: I18n },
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
			const { project, version, owner } = linked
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
			return h.section
				.class(
					'@container overflow-hidden rounded-[20px] border border-solid border-surface-4 shadow-[0_1px_1px_rgba(0,0,0,0.12)]',
				)
				.attr('aria-busy', busy ? 'true' : undefined)
				.children(
					h.div
						.class(
							'flex min-h-[94px] flex-wrap items-center justify-between gap-4 bg-surface-3 px-[18px] py-4',
						)
						.children(
							h.div
								.class('flex min-w-[min(22rem,100%)] flex-[999_1_0%] items-center gap-4 pl-0.5')
								.children(
									h.a
										.attr('href', projectHref)
										.class('shrink-0')
										.children(
											Avatar(h, {
												key: 'icon',
												props: {
													src: project.iconUrl ?? null,
													alt: project.title,
													size: '4rem',
													tintBy: project.title,
													noShadow: true,
												},
											}),
										),
									h.div
										.class('flex min-w-0 flex-1 flex-col gap-1.5')
										.children(
											h.h2
												.class('m-0 text-2xl font-semibold leading-8 text-contrast')
												.children(intl.formatMessage(messages.modpackContent)),
											h.a
												.attr('href', projectHref)
												.class('truncate text-secondary hover:underline')
												.children(project.title),
										),
								),
							h.div.class('flex grow items-center gap-2').children(
								Button(h, { type: 'base', size: 'lg', disabled: busy })
									.class('grow')
									.on('click', Message.ClickedView())
									.children(EyeIcon(h), intl.formatMessage(messages.viewContent)),
								!readOnly &&
									FloatingMenu(h, {
										key: 'more',
										props: {
											label: intl.formatMessage(messages.moreActions),
											align: 'end',
											closeOnClick: true,
											disabled: busy,
											class:
												'inline-flex size-12 items-center justify-center rounded-xl border-2 border-solid border-surface-5 bg-transparent text-primary hover:bg-button-bg',
										},
										slots: {
											default: MoreVerticalIcon(h).class('size-5'),
											popper: h.div
												.class('flex flex-col gap-1 p-1')
												.children(
													MenuItem(h)
														.on('click', Message.ClickedUnlink())
														.children(
															UnlinkIcon(h).class('size-5'),
															intl.formatMessage(messages.unlinkHeader),
														),
												),
										},
									}),
							),
						),
					h.div.class('h-px bg-surface-4'),
					h.div
						.class(
							'flex min-h-14 flex-col items-stretch justify-between gap-x-4 gap-y-3 bg-surface-2 px-[18px] py-4 !font-semibold text-secondary @[480px]:flex-row @[480px]:items-center',
						)
						.children(
							h.div.class('flex min-w-0 flex-wrap items-center gap-2').children(
								h.div.class('flex min-w-0 items-center gap-1.5').children(
									LockIcon(h).class('size-5 shrink-0'),
									h.span
										.class('whitespace-nowrap')
										.children(intl.formatMessage(messages.providedBy)),
									owner !== null &&
										h.a
											.attr(
												'href',
												owner.type === 'user'
													? AppRoute.User.href({ params: { user: owner.name } })
													: `https://modrinth.com/organization/${owner.id}`,
											)
											.class('flex min-w-0 items-center gap-1.5 text-secondary hover:underline')
											.children(
												Avatar(h, {
													key: 'owner',
													props: {
														src: owner.avatar_url,
														alt: owner.name,
														size: '1.5rem',
														circle: owner.type === 'user',
														tintBy: owner.name,
														noShadow: true,
													},
												}),
												h.span.class('truncate').attr('title', owner.name).children(owner.name),
											),
								),
								version !== null && owner !== null && BulletDivider(h).class('!mx-0'),
								version !== null &&
									h.a
										.attr(
											'href',
											AppRoute.Version.href({
												params: { id: project.id, version: version.id },
												search,
											}),
										)
										.class('whitespace-nowrap text-secondary hover:underline')
										.children(version.versionNumber),
							),
							linked.has_update &&
								!readOnly &&
								Button(h, { type: 'colored', color: 'brand', disabled: busy || onCore })
									.class('w-full @[480px]:w-auto')
									.attr('title', onCore ? intl.formatMessage(messages.onCore) : undefined)
									.on('click', Message.ClickedUpdate({ older }))
									.children(DownloadIcon(h), intl.formatMessage(messages.updateAvailable)),
						),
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
	.pipe(Component.provide(Layer.mergeAll(UnlinkModpack.layer, InstallModpackOver.layer)))
