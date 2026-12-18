import { LinkedModpackInfo } from '@amberite/contracts/engine'
import {
	LinkedModpackContent,
	LinkedModpackTag,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { Where } from '@amberite/client-runtime/instances'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { FloatingMenu } from '@amberite/effect-ui/components/floating/FloatingMenu'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { AppRoute } from '../../routes.ts'
import { engines, onEngine } from '../engineCall.ts'
import { MenuItem } from './ContentRow.ts'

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
	unlinkBody: {
		id: 'content.confirm-unlink.admonition-body',
		defaultMessage:
			'Mods and content will be merged with what you added on top of the modpack, and it will stop receiving updates.',
	},
	unlinkButton: { id: 'content.confirm-unlink.unlink-button', defaultMessage: 'Unlink' },
	failed: { id: 'content.managed-card.failed', defaultMessage: 'Could not change the modpack' },
	onCore: {
		id: 'content.managed-card.update-on-core',
		defaultMessage: "Update this server's modpack from the Core's own computer.",
	},
	confirmHeader: {
		id: 'content.confirm-modpack-update.header',
		defaultMessage: '{action, select, downgrade {Downgrade} other {Update}} modpack',
	},
	confirmWarningHeader: {
		id: 'content.confirm-modpack-update.admonition-header',
		defaultMessage: '{action, select, downgrade {Downgrade} other {Update}} warning',
	},
	confirmWarning: {
		id: 'content.confirm-modpack-update.admonition-body',
		defaultMessage:
			'{action, select, downgrade {Downgrading} other {Updating}} may cause compatibility issues. Mods or content you added on top of the modpack will be kept, but may not be compatible with the new version.',
	},
	backupTip: {
		id: 'content.confirm-modpack-update.backup-tip',
		defaultMessage:
			'Back up your worlds first: if the new version breaks them, cancelling the update does not bring them back.',
	},
	confirmButton: {
		id: 'content.confirm-modpack-update.confirm-button',
		defaultMessage: '{action, select, downgrade {Downgrade} other {Update}} modpack',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedUnlink: {},
	ClosedUnlink: {},
	ConfirmedUnlink: {},
	ClickedUpdate: {},
	ClosedUpdate: {},
	ConfirmedUpdate: {},
	Done: {},
	Failed: { reason: Schema.String },
})

const At = { where: Where, instanceId: Schema.String }

/** Stops following the modpack; its files stay as the instance's own. */
class UnlinkModpack extends Command.Service<UnlinkModpack>()('content/UnlinkModpack', {
	args: At,
	success: Message,
	invalidates: () => [LinkedModpackTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId }) =>
					onEngine(where, (engine) => engine.UnlinkModpack({ instanceId })).pipe(
						Effect.matchCause({
							onSuccess: () => Message.Done(),
							onFailure: (cause) => Message.Failed({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Starts installing another version of the modpack, which the download manager follows. */
class UpdateModpack extends Command.Service<UpdateModpack>()('content/UpdateModpack', {
	args: {
		...At,
		projectId: Schema.String,
		versionId: Schema.String,
		title: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
	},
	success: Message,
	invalidates: () => [LinkedModpackTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, projectId, versionId, title, iconUrl }) =>
					onEngine(where, (engine) =>
						engine.InstallPackToExistingInstanceDiscard({
							runId: uuidV4Unsafe(),
							instanceId,
							location: { _tag: 'FromVersionId', projectId, versionId, title, iconUrl },
						}),
					).pipe(
						Effect.matchCause({
							onSuccess: () => Message.Done(),
							onFailure: (cause) => Message.Failed({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * The modpack an instance follows, above its own content: who provides it, its version, its
 * update, the files it brings, and unlinking it.
 */
export const LinkedModpackCard = Html.component({
	name: 'LinkedModpackCard',
	props: Schema.Struct({ ...At, linked: LinkedModpackInfo, readOnly: Schema.Boolean }),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		unlinking: Schema.Boolean,
		confirming: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		content: {
			queryMany: LinkedModpackContent,
			args: ({ props, model }) =>
				model.viewing ? [{ where: props.where, instanceId: props.instanceId }] : [],
		},
	},
})
	.make({
		init: () => ({ viewing: false, unlinking: false, confirming: false }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedUnlink: ($) => $.evolve({ unlinking: true }),
			ClosedUnlink: ($) => $.evolve({ unlinking: false }),
			ConfirmedUnlink: ($) =>
				$.evolve({ unlinking: false }).run(
					UnlinkModpack.make({ where: $.props.where, instanceId: $.props.instanceId }),
				),
			ClickedUpdate: ($) => $.evolve({ confirming: true }),
			ClosedUpdate: ($) => $.evolve({ confirming: false }),
			ConfirmedUpdate: ($) => {
				const { linked, where, instanceId, readOnly } = $.props
				const next = $.evolve({ confirming: false })
				return linked.update_version_id === null || readOnly
					? next
					: next.run(
							UpdateModpack.make({
								where,
								instanceId,
								projectId: linked.project.id,
								versionId: linked.update_version_id,
								title: linked.project.title,
								iconUrl: linked.project.iconUrl ?? null,
							}),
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
			const busy = h.isRunning(UnlinkModpack) || h.isRunning(UpdateModpack)
			const next = linked.update_version
			const action =
				next !== null &&
				version !== null &&
				DateTime.isLessThan(next.datePublished, version.datePublished)
					? 'downgrade'
					: 'update'
			const onCore = where._tag === 'Core'
			const items = h.queries.content[0]?.result
			return h.section
				.class(
					'overflow-hidden rounded-xl border border-solid border-surface-4 shadow-[0_1px_1px_rgba(0,0,0,0.12)]',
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
												.class('m-0 text-xl font-semibold text-contrast')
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
							'flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-3 bg-surface-2 px-[18px] py-4 !font-semibold text-secondary',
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
												h.span.class('truncate').children(owner.name),
											),
								),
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
									.attr('title', onCore ? intl.formatMessage(messages.onCore) : undefined)
									.on('click', Message.ClickedUpdate())
									.children(DownloadIcon(h), intl.formatMessage(messages.updateAvailable)),
						),
					NewModal(h, {
						key: 'update',
						props: {
							open: model.confirming,
							header: intl.formatMessage(messages.confirmHeader, { action }),
							fade: 'warning',
							maxWidth: '500px',
						},
						onEmit: { Hide: () => Message.ClosedUpdate(), AfterHide: () => undefined },
						slots: {
							body: h.div.class('flex flex-col gap-6').children(
								Admonition(h, {
									type: 'warning',
									header: intl.formatMessage(messages.confirmWarningHeader, { action }),
									body: intl.formatMessage(messages.confirmWarning, { action }),
								}),
								h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.backupTip)),
								h.div.class('flex justify-end gap-2').children(
									Button(h, { type: 'outlined' })
										.on('click', Message.ClosedUpdate())
										.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
									Button(h, { type: 'colored', color: 'orange', disabled: busy || readOnly })
										.on('click', Message.ConfirmedUpdate())
										.children(
											DownloadIcon(h),
											intl.formatMessage(messages.confirmButton, { action }),
										),
								),
							),
						},
					}),
					ConfirmModal(h, {
						key: 'unlink',
						props: {
							open: model.unlinking,
							title: intl.formatMessage(messages.unlinkHeader),
							description: intl.formatMessage(messages.unlinkBody),
							proceedLabel: intl.formatMessage(messages.unlinkButton),
							proceedIcon: UnlinkIcon,
							markdown: false,
						},
						onEmit: {
							Proceed: () => Message.ConfirmedUnlink(),
							Hide: () => Message.ClosedUnlink(),
							AfterHide: () => undefined,
						},
					}),
					NewModal(h, {
						key: 'view',
						props: {
							open: model.viewing,
							header: intl.formatMessage(messages.modpackContent),
							maxWidth: '700px',
							width: '700px',
							scrollable: true,
						},
						onEmit: { Hide: () => Message.ClosedView(), AfterHide: () => undefined },
						slots: {
							body: h.div.children(
								items !== undefined &&
									AsyncResult.match(items, {
										onInitial: () => h.p.class('m-0 text-secondary').children('...'),
										onFailure: ({ cause }) =>
											h.p.class('m-0 text-red').children(causeMessage(cause)),
										onSuccess: ({ value }) =>
											h.div.class('flex flex-col gap-2').children(
												value.map((item) =>
													h.div
														.key(item.id)
														.class('flex items-center gap-3')
														.children(
															Avatar(h, {
																key: `icon:${item.id}`,
																props: {
																	src: item.project?.icon_url ?? null,
																	alt: item.project?.title ?? item.file_name,
																	size: '2.5rem',
																	tintBy: item.project?.id ?? item.file_name,
																	noShadow: true,
																},
															}),
															h.div
																.class('flex min-w-0 flex-col')
																.children(
																	h.span
																		.class('truncate font-semibold text-contrast')
																		.children(item.project?.title ?? item.file_name),
																	h.span
																		.class('truncate text-sm text-secondary')
																		.children(item.file_name),
																),
														),
												),
											),
									}),
							),
						},
					}),
				)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(UnlinkModpack.layer, UpdateModpack.layer, LinkedModpackContent.layer),
		),
	)
