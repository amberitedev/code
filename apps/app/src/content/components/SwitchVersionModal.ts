import { Where } from '@amberite/client-runtime/instances'
import { GetProjectVersions } from '@amberite/client-runtime/queries/modrinth'
import type { Version } from '@amberite/contracts/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { VersionChannelIndicator } from '@amberite/ui/components/base/VersionChannelIndicator'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { heldFile } from '../content.ts'
import { engines, onEngine } from '../engineCall.ts'
import { VersionDetails } from './VersionDetails.ts'

const messages = defineMessages({
	header: { id: 'content.switch-version.header', defaultMessage: 'Switch version' },
	packHeader: {
		id: 'instances.updater-modal.header-modpack',
		defaultMessage: 'Switch modpack version',
	},
	search: {
		id: 'content.content-updater.search-version-placeholder',
		defaultMessage: 'Search versions...',
	},
	loading: {
		id: 'content.content-updater.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	none: {
		id: 'content.switch-version.none',
		defaultMessage: 'No versions of this project run on this instance.',
	},
	noMatch: { id: 'instances.updater-modal.no-versions', defaultMessage: 'No versions found' },
	installed: { id: 'content.content-updater.installed', defaultMessage: 'Installed' },
	warning: {
		id: 'instances.updater-modal.warning-app',
		defaultMessage:
			'Updating can break your instance. Review version changelogs and back up first.',
	},
	serverWarning: {
		id: 'instances.updater-modal.warning-web',
		defaultMessage: 'Updating can break your world. Review version changelogs and back up first.',
	},
	switch: { id: 'instances.updater-modal.switch-to', defaultMessage: 'Switch to {version}' },
	failed: { id: 'content.switch-version.failed', defaultMessage: 'Could not switch the version' },
})

/** The file whose version the modal switches, or the instance's modpack. */
export const SwitchTarget = Schema.Struct({
	/** Null for the modpack, whose every version is offered and whose pick the parent installs. */
	path: Schema.NullOr(Schema.String),
	projectId: Schema.String,
	versionId: Schema.String,
	/** The version picked when it opens, the installed one unless given. */
	initialVersionId: Schema.optional(Schema.String),
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	gameVersion: Schema.String,
	/** Only a mod runs on the instance's loader, as in Browse; null for anything else. */
	loader: Schema.NullOr(Schema.String),
})
export type SwitchTarget = typeof SwitchTarget.Type

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Picked: { versionId: Schema.String },
	ClickedSwitch: {},
	Switched: {},
	Failed: { reason: Schema.String },
	Hid: {},
})

export const SwitchVersionModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/** The modpack's version was picked. `older` than the installed one. */
	PickedPack: { versionId: Schema.String, older: Schema.Boolean },
})

/** Replaces the file with another version of its project; the list's watch shows the new file. */
export class SwitchVersion extends Command.Service<SwitchVersion>()('content/SwitchVersion', {
	args: {
		where: Where,
		instanceId: Schema.String,
		projectPath: Schema.String,
		versionId: Schema.String,
		/** The project's name, for saying why its file could not change. */
		title: Schema.String,
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, title, ...file }) =>
					onEngine(where, (engine) => engine.SwitchProjectVersion(file)).pipe(
						Effect.as(Message.Switched()),
						Effect.catchTags({
							FileBusy: () => Effect.succeed(Message.Failed({ reason: heldFile(where, title) })),
						}),
						Effect.catchCause((cause) =>
							Effect.succeed(Message.Failed({ reason: causeMessage(cause) })),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Picks another version of one file's project, among those that run on the instance. The parent
 * owns `target` and clears it on `Closed`.
 */
export const SwitchVersionModal = Html.component({
	name: 'SwitchVersionModal',
	props: Schema.Struct({
		where: Where,
		instanceId: Schema.String,
		target: Schema.NullOr(SwitchTarget),
	}),
	model: Schema.Struct({ search: Schema.String, picked: Schema.NullOr(Schema.String) }),
	message: Message,
	events: SwitchVersionModalEvents,
	reads: { intl: I18n },
	queries: {
		versions: {
			queryMany: GetProjectVersions,
			args: ({ props: { target } }) =>
				target === null
					? []
					: [
							{
								id: target.projectId,
								...(target.path === null ? {} : { gameVersions: [target.gameVersion] }),
								...(target.loader === null ? {} : { loaders: [target.loader] }),
							},
						],
		},
	},
})
	.make({
		init: () => ({ search: '', picked: null }),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Picked: ($, { versionId }) => $.evolve({ picked: versionId }),
			ClickedSwitch: ($) => {
				const { target, where, instanceId } = $.props
				const picked = $.model.picked ?? target?.initialVersionId ?? null
				if (target === null || picked === null) return $.model
				if (target.path === null) {
					const result = $.queries.versions[0]?.result
					const versions = result !== undefined && AsyncResult.isSuccess(result) ? result.value : []
					const at = (id: string) => versions.find((version) => version.id === id)?.datePublished
					const [from, to] = [at(target.versionId), at(picked)]
					return $.evolve({ search: '', picked: null }).emit(
						SwitchVersionModalEvents.PickedPack({
							versionId: picked,
							older: from !== undefined && to !== undefined && DateTime.isLessThan(to, from),
						}),
					)
				}
				return $.run(
					SwitchVersion.make({
						where,
						instanceId,
						projectPath: target.path,
						versionId: picked,
						title: target.title,
					}),
				)
			},
			Switched: ($) =>
				$.evolve({ search: '', picked: null }).emit(SwitchVersionModalEvents.Closed()),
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
			Hid: ($) => $.evolve({ search: '', picked: null }).emit(SwitchVersionModalEvents.Closed()),
		},
		view: (h, { search, picked }) => {
			const intl = h.reads.intl
			const { target, where } = h.props
			const running = h.isRunning(SwitchVersion)
			const result = h.queries.versions[0]?.result
			const versions = result !== undefined && AsyncResult.isSuccess(result) ? result.value : []
			const query = search.trim().toLowerCase()
			const shown = versions.filter(
				(version) => query === '' || version.versionNumber.toLowerCase().includes(query),
			)
			const selected = versions.find(
				({ id }) => id === (picked ?? target?.initialVersionId ?? target?.versionId),
			)
			const row = (version: Version) => {
				const active = version.id === selected?.id
				return h.button
					.key(version.id)
					.attrs({ type: 'button', role: 'option', 'aria-selected': active ? 'true' : 'false' })
					.disabled(running)
					.class(
						'flex h-10 shrink-0 cursor-pointer items-center justify-between gap-2 rounded-xl border-none px-4 py-2.5 transition-colors',
						active ? 'bg-surface-5' : 'bg-transparent hover:bg-button-bg',
					)
					.on('click', Message.Picked({ versionId: version.id }))
					.children(
						h.div.class('flex min-w-0 items-center gap-2').children(
							VersionChannelIndicator(h, {
								intl,
								channel: version.versionType,
								size: 'sm',
							}).class('shrink-0'),
							h.span
								.class('truncate font-semibold', active ? 'text-brand' : 'text-contrast')
								.attr('title', version.versionNumber)
								.children(version.versionNumber),
						),
						version.id === target?.versionId &&
							h.span
								.class(
									'flex shrink-0 items-center rounded-full border border-solid border-green bg-highlight-green px-2.5 py-0.5 text-sm font-medium text-green',
								)
								.children(intl.formatMessage(messages.installed)),
					)
			}
			return NewModal(h, {
				props: {
					open: target !== null,
					width: '928px',
					maxWidth: '928px',
					noPadding: true,
					disableClose: running,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					title: h.div.class('flex items-center gap-3').children(
						target !== null &&
							Avatar(h, {
								key: 'icon',
								props: {
									src: target.iconUrl,
									alt: target.title,
									size: '3rem',
									tintBy: target.projectId,
								},
							}),
						h.span
							.class('text-lg font-extrabold text-contrast')
							.children(
								intl.formatMessage(target?.path === null ? messages.packHeader : messages.header),
							),
					),
					body: h.div.children(
						h.div
							.class(
								'flex h-[min(550px,calc(100dvh-17rem))] border-0 border-b border-solid border-surface-4',
							)
							.children(
								h.div.class('flex w-[300px] shrink-0 flex-col bg-surface-3').children(
									h.div.class('p-4 pb-2').children(
										Input(h, {
											key: 'search',
											value: search,
											icon: SearchIcon,
											wrapperClass: 'w-full',
											placeholder: intl.formatMessage(messages.search),
											onInput: (value) => Message.Searched({ search: String(value ?? '') }),
										}),
									),
									h.div
										.attr('role', 'listbox')
										.attr('aria-label', intl.formatMessage(messages.header))
										.class('flex flex-1 flex-col gap-1.5 overflow-y-auto px-4 pb-4')
										.children(
											shown.map(row),
											shown.length === 0 &&
												h.div
													.key('none')
													.class('p-4 text-center text-sm text-secondary')
													.children(
														result === undefined || AsyncResult.isInitial(result)
															? intl.formatMessage(messages.loading)
															: AsyncResult.isFailure(result)
																? causeMessage(result.cause)
																: intl.formatMessage(
																		versions.length === 0 ? messages.none : messages.noMatch,
																	),
													),
										),
								),
								h.div.class('w-px shrink-0 bg-divider'),
								h.div
									.class('relative flex min-h-0 min-w-0 flex-1 flex-col bg-bg')
									.attr('aria-live', 'polite')
									.children(selected && VersionDetails(h, { intl, version: selected })),
							),
						h.div.class('flex w-full items-center gap-4 p-4').children(
							h.div
								.class('mr-auto flex max-w-[55%] flex-1 items-center gap-2 text-orange')
								.children(
									TriangleAlertIcon(h).class('size-6 shrink-0'),
									h.span.children(
										intl.formatMessage(
											where._tag === 'Core' ? messages.serverWarning : messages.warning,
										),
									),
								),
							h.div.class('ml-auto flex shrink-0 gap-2').children(
								Button(h, { type: 'outlined', disabled: running })
									.on('click', Message.Hid())
									.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
								Button(h, {
									type: 'colored',
									color: 'brand',
									disabled: running || selected === undefined || selected.id === target?.versionId,
								})
									.on('click', Message.ClickedSwitch())
									.children(
										ArrowLeftRightIcon(h),
										intl.formatMessage(messages.switch, {
											version: selected?.versionNumber ?? '...',
										}),
									),
							),
						),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(SwitchVersion.layer, GetProjectVersions.layer)))
