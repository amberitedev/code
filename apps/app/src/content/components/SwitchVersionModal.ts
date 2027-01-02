import { Where } from '@amberite/client-runtime/instances'
import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { GetProjectVersions, GetVersion } from '@amberite/client-runtime/queries/modrinth'
import type { Version } from '@amberite/contracts/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { VersionChannelIndicator } from '@amberite/ui/components/base/VersionChannelIndicator'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import {
	versionChangesGameVersion,
	versionMatchesCompatibilityTarget,
} from '@amberite/ui/utils/version-compatibility'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { outlivePage } from '../../outlivePage.ts'
import { heldFile } from '../content.ts'
import { engines, onEngine } from '../engineCall.ts'
import { VersionDetails } from './VersionDetails.ts'

const messages = defineMessages({
	header: { id: 'instances.updater-modal.header', defaultMessage: 'Update version' },
	switchHeader: { id: 'instances.updater-modal.header-switch', defaultMessage: 'Switch version' },
	packHeader: {
		id: 'instances.updater-modal.header-modpack',
		defaultMessage: 'Switch modpack version',
	},
	search: { id: 'instances.updater-modal.search-placeholder', defaultMessage: 'Search version...' },
	loading: {
		id: 'instances.updater-modal.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	loadingChangelog: {
		id: 'instances.updater-modal.loading-changelog',
		defaultMessage: 'Loading changelog...',
	},
	noMatch: { id: 'instances.updater-modal.no-versions', defaultMessage: 'No versions found' },
	select: {
		id: 'instances.updater-modal.select-version',
		defaultMessage: 'Select a version to view its changelog',
	},
	showIncompatible: {
		id: 'instances.updater-modal.show-incompatible',
		defaultMessage: 'Show incompatible',
	},
	hideIncompatible: {
		id: 'instances.updater-modal.hide-incompatible',
		defaultMessage: 'Hide incompatible',
	},
	current: { id: 'instances.updater-modal.badge.current', defaultMessage: 'Current' },
	incompatible: {
		id: 'instances.updater-modal.badge.incompatible',
		defaultMessage: 'Incompatible',
	},
	warning: {
		id: 'instances.updater-modal.warning-app',
		defaultMessage:
			'Updating can break your instance. Review version changelogs and back up first.',
	},
	serverWarning: {
		id: 'instances.updater-modal.warning-web',
		defaultMessage: 'Updating can break your world. Review version changelogs and back up first.',
	},
	downgrade: {
		id: 'instances.updater-modal.downgrade-to',
		defaultMessage: 'Downgrade to {version}',
	},
	update: { id: 'instances.updater-modal.update-to', defaultMessage: 'Update to {version}' },
	switch: { id: 'instances.updater-modal.switch-to', defaultMessage: 'Switch to {version}' },
	incompatibleTitle: {
		id: 'instances.updater-modal.incompatible-update.header',
		defaultMessage: 'Update to incompatible version?',
	},
	incompatibleBody: {
		id: 'instances.updater-modal.incompatible-update.description',
		defaultMessage:
			'{version} is not marked as compatible with this installation. It may fail to launch or behave unexpectedly.',
	},
	updateAnyway: {
		id: 'instances.updater-modal.incompatible-update.proceed',
		defaultMessage: 'Update anyway',
	},
	failedOnServer: { id: 'hosting.content.failed-to-update', defaultMessage: 'Failed to update' },
})

/** The file whose version the modal switches, or the instance's modpack. */
export const SwitchTarget = Schema.Struct({
	/** Null for the modpack, whose every version is offered and whose pick the parent installs. */
	path: Schema.NullOr(Schema.String),
	projectId: Schema.String,
	versionId: Schema.String,
	/** The version it opens on to update to; without one the user switches from the installed one. */
	initialVersionId: Schema.optional(Schema.String),
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	gameVersion: Schema.String,
	loader: Schema.String,
})
export type SwitchTarget = typeof SwitchTarget.Type

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Picked: { versionId: Schema.String },
	ToggledIncompatible: {},
	ClickedSwitch: { shift: Schema.Boolean },
	ConfirmedIncompatible: {},
	ClosedIncompatible: {},
	Switched: {},
	Failed: { reason: Schema.String },
	/** A file's switch ended, failed with `reason` or not. */
	Ended: { path: Schema.String, reason: Schema.NullOr(Schema.String) },
	FailedLoad: { reason: Schema.String },
	Hid: {},
	Closed: {},
})

export const SwitchVersionModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/**
	 * The modpack's version was picked, and what to ask before it installs, if anything. The modal
	 * stays as it is until the parent clears `target`, so backing out can return to it.
	 */
	PickedPack: {
		versionId: Schema.String,
		ask: Schema.NullOr(Schema.Literals(['update', 'downgrade'])),
	},
	/** On an instance the modal closes as a file starts to change, and its row shows the install. */
	Installing: { paths: Schema.Array(Schema.String) },
	/** The change of `paths` ended, done or failed. */
	Settled: { paths: Schema.Array(Schema.String) },
})

/** Replaces the file with another version of its project. */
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
	// The list watches its files. A modpack's are read once.
	invalidates: ({ where, instanceId }) => [LinkedModpackContent.entry({ where, instanceId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, title, ...file }) =>
					onEngine(where, (engine) => engine.SwitchProjectVersion(file)).pipe(
						outlivePage,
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

const isCompatible = (version: Version, target: SwitchTarget) =>
	versionMatchesCompatibilityTarget(
		{ game_versions: [...version.gameVersions], loaders: [...version.loaders] },
		target,
	)

const changesGameVersion = (version: Version, target: SwitchTarget) =>
	versionChangesGameVersion(
		{ game_versions: [...version.gameVersions], loaders: [...version.loaders] },
		target.gameVersion,
	)

/** The project's versions newest first, with the one to open on even when the project hides it. */
const versionsOf = (
	listed: AsyncResult.AsyncResult<ReadonlyArray<Version>, unknown> | undefined,
	pinned: AsyncResult.AsyncResult<Version, unknown>,
): ReadonlyArray<Version> => {
	if (listed === undefined || !AsyncResult.isSuccess(listed)) return []
	return AsyncResult.isSuccess(pinned)
		? [...listed.value, pinned.value].sort(
				(a, b) => b.datePublished.epochMilliseconds - a.datePublished.epochMilliseconds,
			)
		: listed.value
}

const selectedOf = (
	versions: ReadonlyArray<Version>,
	picked: string | null,
	target: SwitchTarget | null,
) => {
	const id = picked ?? target?.initialVersionId ?? target?.versionId
	return versions.find((version) => version.id === id) ?? versions[0]
}

const isDowngrade = (
	versions: ReadonlyArray<Version>,
	selected: Version,
	target: SwitchTarget | null,
) => {
	const current = versions.find(({ id }) => id === target?.versionId)
	return current !== undefined && DateTime.isLessThan(selected.datePublished, current.datePublished)
}

const closed = { search: '', picked: null, incompatible: false, asking: false }

/**
 * Picks another version of one file's project, or of the modpack. The parent owns `target` and
 * clears it on `Closed`.
 */
export const SwitchVersionModal = Html.component({
	name: 'SwitchVersionModal',
	props: Schema.Struct({
		where: Where,
		instanceId: Schema.String,
		target: Schema.NullOr(SwitchTarget),
		/** Nothing can change now, for the reason in `refused` if there is one to give. */
		locked: Schema.Boolean,
		refused: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		search: Schema.String,
		picked: Schema.NullOr(Schema.String),
		incompatible: Schema.Boolean,
		asking: Schema.Boolean,
	}),
	message: Message,
	events: SwitchVersionModalEvents,
	reads: { intl: I18n },
	queries: {
		versions: {
			queryMany: GetProjectVersions,
			args: ({ props: { target } }) => (target === null ? [] : [{ id: target.projectId }]),
		},
		pinned: {
			query: GetVersion,
			args: ({ props: { target }, queries }) => {
				const listed = queries.versions[0]?.result
				const id = target?.initialVersionId
				return id === undefined ||
					listed === undefined ||
					!AsyncResult.isSuccess(listed) ||
					listed.value.some((version) => version.id === id)
					? undefined
					: { id }
			},
		},
	},
})
	.make({
		init: () => closed,
		subscriptions: ({ props: { target }, queries }) => {
			const listed = queries.versions[0]?.result
			return [
				Subscription.make('closed', target === null, (gone) =>
					gone ? Stream.make(Message.Closed()) : Stream.empty,
				),
				target !== null &&
					listed !== undefined &&
					AsyncResult.isFailure(listed) &&
					Subscription.make('failed-load', target.projectId, () =>
						Stream.make(Message.FailedLoad({ reason: causeMessage(listed.cause) })),
					),
			]
		},
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Picked: ($, { versionId }) => $.evolve({ picked: versionId }),
			ToggledIncompatible: ($) => $.evolve({ incompatible: (shown) => !shown }),
			ClosedIncompatible: ($) => $.evolve({ asking: false }),
			ConfirmedIncompatible: ($) => {
				const { target } = $.props
				const versions = versionsOf($.queries.versions[0]?.result, $.queries.pinned)
				const selected = selectedOf(versions, $.model.picked, target)
				return selected === undefined
					? $.model
					: $.evolve({ asking: false }).emit(
							SwitchVersionModalEvents.PickedPack({
								versionId: selected.id,
								ask: isDowngrade(versions, selected, target) ? 'downgrade' : null,
							}),
						)
			},
			ClickedSwitch: ($, { shift }) => {
				const { target, where, instanceId } = $.props
				const versions = versionsOf($.queries.versions[0]?.result, $.queries.pinned)
				const selected = selectedOf(versions, $.model.picked, target)
				if (target === null || selected === undefined || $.props.locked) return $.model
				if (target.path === null) {
					const moves = changesGameVersion(selected, target)
					if (!shift && !moves && !isCompatible(selected, target)) return $.evolve({ asking: true })
					const older = isDowngrade(versions, selected, target)
					return $.emit(
						SwitchVersionModalEvents.PickedPack({
							versionId: selected.id,
							ask: shift ? null : older ? 'downgrade' : moves ? 'update' : null,
						}),
					)
				}
				const path = target.path
				const switching = SwitchVersion.make({
					where,
					instanceId,
					projectPath: path,
					versionId: selected.id,
					title: target.title,
				}).pipe(
					Command.map((outcome) =>
						Message.Ended({ path, reason: outcome._tag === 'Failed' ? outcome.reason : null }),
					),
				)
				// A server's modal waits for the switch, as hosting's does.
				return where._tag === 'Core'
					? $.run(switching)
					: $.set(closed)
							.emit(
								SwitchVersionModalEvents.Installing({ paths: [path] }),
								SwitchVersionModalEvents.Closed(),
							)
							.run(switching)
			},
			Switched: ($) => $.model,
			Failed: ($) => $.model,
			Ended: ($, { path, reason }) => {
				const told =
					reason === null
						? $
						: $.send(
								Notifications,
								NotificationChange.Added({
									notification: {
										title: $.reads.intl.formatMessage(
											$.props.where._tag === 'Core'
												? messages.failedOnServer
												: commonMessages.errorNotificationTitle,
										),
										text: reason,
										type: 'error',
									},
								}),
							)
				if ($.props.where._tag === 'Local')
					return told.emit(SwitchVersionModalEvents.Settled({ paths: [path] }))
				return reason === null ? told.set(closed).emit(SwitchVersionModalEvents.Closed()) : told
			},
			FailedLoad: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(commonMessages.failedToLoadVersionsLabel),
							text: reason,
							type: 'error',
						},
					}),
				),
			Closed: ($) => $.set(closed),
			Hid: ($) => $.set(closed).emit(SwitchVersionModalEvents.Closed()),
		},
		view: (h, { search, picked, incompatible, asking }) => {
			const intl = h.reads.intl
			const { target, where, locked, refused } = h.props
			// Only a server's modal stays open while its switch runs.
			const running = where._tag === 'Core' && h.isRunning(SwitchVersion)
			const isPack = target?.path === null
			const result = h.queries.versions[0]?.result
			const loading = result === undefined || AsyncResult.isInitial(result)
			const versions = versionsOf(result, h.queries.pinned)
			const selected = selectedOf(versions, picked, target)
			const suits = (version: Version) => isPack || target === null || isCompatible(version, target)
			const query = search.toLowerCase()
			const shown = versions.filter(
				(version) =>
					(version.name.toLowerCase().includes(query) ||
						version.versionNumber.toLowerCase().includes(query)) &&
					(incompatible ||
						version.id === selected?.id ||
						version.id === target?.versionId ||
						version.id === target?.initialVersionId ||
						suits(version)),
			)
			const header = intl.formatMessage(
				isPack
					? messages.packHeader
					: target?.initialVersionId === undefined
						? messages.switchHeader
						: messages.header,
			)
			const action =
				selected !== undefined && isDowngrade(versions, selected, target)
					? messages.downgrade
					: !isPack && target?.initialVersionId === undefined
						? messages.switch
						: messages.update
			const row = (version: Version) => {
				const active = version.id === selected?.id
				return h.button
					.key(version.id)
					.attrs({ type: 'button', role: 'option', 'aria-selected': active ? 'true' : 'false' })
					.disabled(running)
					.class(
						'flex h-10 shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg border-none px-4 py-2.5 transition-colors',
						active ? 'bg-button-bgSelected' : 'bg-transparent hover:bg-button-bg',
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
								.class('truncate font-semibold text-contrast')
								.attr('title', version.versionNumber)
								.children(version.versionNumber),
						),
						version.id === target?.versionId
							? h.span
									.class(
										'flex shrink-0 items-center rounded-full border border-solid border-surface-5 bg-surface-4 px-2.5 py-0.5 text-sm font-medium text-primary',
									)
									.children(intl.formatMessage(messages.current))
							: !suits(version) &&
									h.span
										.class(
											'flex shrink-0 items-center rounded-full border border-solid border-brand-orange bg-highlight-orange p-1 text-brand-orange',
										)
										.attr('title', intl.formatMessage(messages.incompatible))
										.children(
											CircleAlertIcon(h)
												.class('size-4')
												.attr('aria-label', intl.formatMessage(messages.incompatible)),
										),
					)
			}
			const modal = NewModal(h, {
				key: 'modal',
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
						target?.iconUrl != null &&
							Avatar(h, {
								key: 'icon',
								props: {
									src: target.iconUrl,
									alt: target.title,
									size: '3rem',
									tintBy: target.projectId,
								},
							}),
						h.span.class('text-lg font-extrabold text-contrast').children(header),
					),
					body: h.div.children(
						h.div
							.class(
								'flex h-[min(550px,calc(100dvh-17rem))] border border-solid border-transparent border-b-surface-4',
							)
							.children(
								h.div.class('relative flex w-[300px] shrink-0 flex-col bg-surface-3').children(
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
									h.div.class('flex-1 overflow-y-auto px-4', isPack ? 'pb-4' : 'pb-16').children(
										loading
											? h.div
													.key('loading')
													.class('flex h-full flex-col items-center justify-center gap-2')
													.children(
														SpinnerIcon(h).class('h-8 w-8 text-secondary'),
														h.span
															.class('text-sm text-secondary')
															.children(intl.formatMessage(messages.loading)),
													)
											: h.div
													.key('versions')
													.class('min-h-full')
													.children(
														h.div
															.attrs({ role: 'listbox', 'aria-label': header })
															.class('flex flex-col gap-1.5')
															.children(shown.map(row)),
														shown.length === 0 &&
															h.div
																.class('p-4 text-center text-sm text-secondary')
																.children(intl.formatMessage(messages.noMatch)),
													),
									),
									!isPack &&
										h.div
											.class(
												'pointer-events-none absolute inset-x-0 bottom-0 flex h-24 flex-col items-center justify-end bg-gradient-to-b from-transparent to-surface-3 to-70% pb-3',
											)
											.children(
												Button(h, { type: 'quiet' })
													.class('pointer-events-auto flex items-center gap-1.5')
													.on('click', Message.ToggledIncompatible())
													.children(
														(incompatible ? EyeOffIcon : EyeIcon)(h).class('h-6 w-6'),
														h.span
															.class('font-medium')
															.children(
																intl.formatMessage(
																	incompatible
																		? messages.hideIncompatible
																		: messages.showIncompatible,
																),
															),
													),
											),
								),
								h.div.class('w-px shrink-0 bg-divider'),
								h.div
									.class('relative flex min-h-0 min-w-0 flex-1 flex-col bg-bg')
									.attr('aria-live', 'polite')
									.children(
										selected === undefined
											? loading
												? h.div
														.key('loading')
														.class(
															'flex h-full flex-1 flex-col items-center justify-center gap-2 bg-bg text-secondary',
														)
														.children(
															SpinnerIcon(h).class('h-6 w-6'),
															h.span
																.class('text-sm')
																.children(intl.formatMessage(messages.loadingChangelog)),
														)
												: h.div
														.key('nothing')
														.class('flex flex-1 items-center justify-center bg-bg text-secondary')
														.children(intl.formatMessage(messages.select))
											: VersionDetails(h, { intl, version: selected }),
									),
							),
						h.div
							.class(
								'flex w-full items-center gap-4 border-0 border-t border-solid border-surface-4 p-4',
							)
							.children(
								!isPack &&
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
									Button(h, { disabled: running })
										.on('click', Message.Hid())
										.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
									HoverTip(h, {
										key: 'action',
										text: locked ? refused : undefined,
										labelled: false,
										trigger: Button(h, {
											type: 'colored',
											color: 'brand',
											disabled:
												running ||
												locked ||
												selected === undefined ||
												selected.id === target?.versionId,
										})
											.on('click', ({ shift }) => Message.ClickedSwitch({ shift }))
											.children(
												running ? SpinnerIcon(h).class('size-5') : DownloadIcon(h),
												running
													? intl.formatMessage(commonMessages.installingLabel)
													: intl.formatMessage(action, {
															version: selected?.versionNumber ?? '...',
														}),
											),
									}),
								),
							),
					),
				},
			})
			return h.div.class('contents').children(
				modal,
				ConfirmModal(h, {
					key: 'incompatible',
					props: {
						open: asking,
						title: intl.formatMessage(messages.incompatibleTitle),
						description: intl.formatMessage(messages.incompatibleBody, {
							version: selected?.versionNumber ?? '...',
						}),
						proceedIcon: DownloadIcon,
						proceedLabel: intl.formatMessage(messages.updateAnyway),
						danger: false,
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedIncompatible(),
						Hide: () => Message.ClosedIncompatible(),
						AfterHide: () => undefined,
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(SwitchVersion.layer, GetProjectVersions.layer, GetVersion.layer),
		),
	)
