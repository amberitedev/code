import type { ProjectType } from '@amberite/contracts/engine'
import { InstallCandidates } from '@amberite/client-runtime/queries/content/InstanceContent'
import { ListStatus } from '@amberite/ui/components/base/ListStatus'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { InstallProject } from '../content/install.ts'

const messages = defineMessages({
	header: { id: 'install-modal.header', defaultMessage: 'Install {project}' },
	incompatible: { id: 'install-modal.incompatible', defaultMessage: 'Not compatible' },
	none: {
		id: 'install-modal.no-instances',
		defaultMessage: 'You have no instances this project can go into.',
	},
	installed: { id: 'install-modal.installed', defaultMessage: 'Installed {project}' },
	failed: { id: 'install-modal.failed', defaultMessage: 'Could not install {project}' },
})

/** A project waiting for an instance to go into. `versionId` null installs the newest that fits. */
export const Picking = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.NullOr(Schema.String),
	title: Schema.String,
	projectType: Schema.String,
	targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
})
export type Picking = typeof Picking.Type

/** What the picker needs of a Modrinth project, to install `versionId` or the newest that fits. */
export const pickingOf = (
	project: {
		readonly id: string
		readonly title: string
		readonly projectType: string
		readonly gameVersions: ReadonlyArray<string>
		readonly loaders: ReadonlyArray<string>
	},
	versionId: string | null,
): Picking => ({
	projectId: project.id,
	versionId,
	title: project.title,
	projectType: project.projectType,
	targets: project.gameVersions.flatMap((game_version) =>
		(project.loaders.length === 0 ? ['vanilla'] : project.loaders).map((loader) => ({
			game_version,
			loader,
		})),
	),
})

const Message = UiSchema.TaggedEnum({
	ClickedInstall: { instanceId: Schema.String },
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
	Hid: {},
})

const InstallToInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const engineType = (projectType: string): ProjectType =>
	projectType === 'shader'
		? 'shaderpack'
		: ((['mod', 'datapack', 'resourcepack', 'plugin'] as const).find(
				(type) => type === projectType,
			) ?? 'mod')

/**
 * Asks which of this machine's instances a project goes into, when the page it was found on has
 * none. Open while `picking` is set; the parent clears it on `Closed`.
 */
export const InstallToInstanceModal = Html.component({
	name: 'InstallToInstanceModal',
	props: Schema.Struct({ picking: Schema.NullOr(Picking) }),
	model: Schema.Struct({ installing: Schema.NullOr(Schema.String) }),
	message: Message,
	events: InstallToInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		candidates: {
			queryMany: InstallCandidates,
			args: ({ props }) =>
				props.picking === null
					? []
					: [
							{
								projectId: props.picking.projectId,
								projectType: engineType(props.picking.projectType),
								targets: props.picking.targets,
							},
						],
		},
	},
})
	.make({
		init: () => ({ installing: null }),
		update: {
			ClickedInstall: ($, { instanceId }) => {
				const { picking } = $.props
				if (picking === null) return $.model
				return $.evolve({ installing: instanceId }).run(
					InstallProject.make({
						where: { _tag: 'Local' },
						instanceId,
						projectId: picking.projectId,
						versionId: picking.versionId,
						projectType: picking.projectType,
					}),
				)
			},
			Installed: ($) =>
				$.evolve({ installing: null })
					.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.installed, {
									project: $.props.picking?.title ?? '',
								}),
								type: 'success',
							},
						}),
					)
					.emit(InstallToInstanceModalEvents.Closed()),
			InstallFailed: ($, { reason }) =>
				$.evolve({ installing: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed, {
								project: $.props.picking?.title ?? '',
							}),
							text: reason,
							type: 'error',
						},
					}),
				),
			Hid: ($) => $.emit(InstallToInstanceModalEvents.Closed()),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const { picking } = h.props
			const candidates = h.queries.candidates[0]?.result
			return NewModal(h, {
				props: {
					open: picking !== null,
					header: intl.formatMessage(messages.header, { project: picking?.title ?? '' }),
					maxWidth: '560px',
					width: '560px',
					scrollable: true,
					disableClose: model.installing !== null,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-2').children(
						candidates !== undefined &&
							AsyncResult.match(candidates, {
								onInitial: () => ListStatus(h, { loading: true }),
								onFailure: ({ cause }) => h.p.class('m-0 text-red').children(causeMessage(cause)),
								onSuccess: ({ value }) =>
									value.length === 0
										? ListStatus(h, { empty: intl.formatMessage(messages.none) })
										: h.div.class('flex flex-col gap-2').children(
												value.map((candidate) =>
													h.div
														.key(candidate.id)
														.class(
															'flex items-center justify-between gap-3 rounded-xl bg-surface-3 px-4 py-3',
														)
														.children(
															h.div
																.class('flex min-w-0 flex-col')
																.children(
																	h.span
																		.class('truncate font-semibold text-contrast')
																		.children(candidate.name),
																	h.span
																		.class('text-sm text-secondary')
																		.children(`${candidate.loader} ${candidate.game_version}`),
																),
															candidate.installed
																? Button(h, { type: 'outlined', disabled: true }).children(
																		CheckIcon(h),
																		intl.formatMessage(commonMessages.installedLabel),
																	)
																: Button(h, {
																		type: 'colored',
																		color: 'brand',
																		disabled: !candidate.compatible || model.installing !== null,
																	})
																		.on(
																			'click',
																			Message.ClickedInstall({ instanceId: candidate.id }),
																		)
																		.children(
																			DownloadIcon(h),
																			intl.formatMessage(
																				candidate.compatible
																					? commonMessages.installButton
																					: messages.incompatible,
																			),
																		),
														),
												),
											),
							}),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(InstallCandidates.layer, InstallProject.layer)))
