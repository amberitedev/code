import { Where } from '@amberite/client-runtime/instances'
import { GetProjectVersions, GetTags } from '@amberite/client-runtime/queries/modrinth'
import { ReleaseChannel } from '@amberite/contracts/engine'
import type { Version } from '@amberite/contracts/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { VersionChannelIndicator } from '@amberite/ui/components/base/VersionChannelIndicator'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import {
	getCompatibleLoaderAliases,
	normalizeLoaderAlias,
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
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { VersionDetails } from '../content/components/VersionDetails.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { versionLabelsOf } from '../project/ProjectVersions.ts'

const messages = defineMessages({
	header: {
		id: 'instances.updater-modal.incompatibility-warning-header',
		defaultMessage: 'Choose version',
	},
	search: {
		id: 'instances.updater-modal.search-placeholder',
		defaultMessage: 'Search version...',
	},
	none: { id: 'instances.updater-modal.no-versions', defaultMessage: 'No versions found' },
	loading: {
		id: 'instances.updater-modal.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	loadingChangelog: {
		id: 'instances.updater-modal.loading-changelog',
		defaultMessage: 'Loading changelog...',
	},
	showIncompatible: {
		id: 'instances.updater-modal.show-incompatible',
		defaultMessage: 'Show incompatible',
	},
	hideIncompatible: {
		id: 'instances.updater-modal.hide-incompatible',
		defaultMessage: 'Hide incompatible',
	},
	incompatible: {
		id: 'instances.updater-modal.badge.incompatible',
		defaultMessage: 'Incompatible',
	},
	selectVersion: {
		id: 'instances.updater-modal.select-version',
		defaultMessage: 'Select a version to view its changelog',
	},
	incompatibleWarning: {
		id: 'instances.updater-modal.incompatibility-warning',
		defaultMessage:
			'This version is not marked as compatible with this instance. Dependencies will not be installed automatically.',
	},
	noneMatch: {
		id: 'app.content-install.no-compatible-versions',
		defaultMessage:
			'No available versions match {compatibilityLabel}. Select a version to install anyway. Dependencies will not be installed automatically.',
	},
	installAnyway: { id: 'instances.updater-modal.install-anyway', defaultMessage: 'Install anyway' },
	installVersion: {
		id: 'instances.updater-modal.install-version',
		defaultMessage: 'Install {version}',
	},
})

/** What an instance or server a version is chosen for runs. */
const InstallTarget = Schema.Struct({
	gameVersion: Schema.String,
	loader: Schema.String,
	channel: ReleaseChannel,
})

/** The project whose version is chosen. */
export const Choosing = Schema.Struct({
	projectId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	/** The version it opens on. */
	versionId: Schema.optional(Schema.String),
	/** The only version to list, when that one was asked for. */
	onlyVersionId: Schema.optional(Schema.String),
	/**
	 * What the filters ask for, when Install was pressed with filters the target can't run. The
	 * modal then starts on the newest version they match, and lists every version.
	 */
	filters: Schema.NullOr(
		Schema.Struct({
			gameVersions: Schema.Array(Schema.String),
			loaders: Schema.Array(Schema.String),
		}),
	),
})
export type Choosing = typeof Choosing.Type

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	ToggledIncompatible: {},
	Picked: { versionId: Schema.String },
	ClickedInstall: { versionId: Schema.String, compatible: Schema.Boolean },
	Hid: {},
})

export const ChooseVersionModalEvents = UiSchema.TaggedEnum({
	/** A version was picked; one that isn't `compatible` goes in without its dependencies. */
	Chose: { versionId: Schema.String, compatible: Schema.Boolean },
	Closed: {},
})

const AloneOutcome = UiSchema.TaggedEnum({
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
})

/** Installs one version as it is, without its dependencies or a check that it fits. */
export class InstallVersionAlone extends Command.Service<InstallVersionAlone>()(
	'browse/InstallVersionAlone',
	{
		args: {
			where: Where,
			instanceId: Schema.String,
			projectId: Schema.String,
			versionId: Schema.String,
		},
		success: AloneOutcome,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, projectId, versionId }) =>
					onEngine(where, (engine) =>
						engine.AddProjectFromVersion({
							instanceId,
							versionId,
							reason: 'standalone',
							dependentOnVersionId: null,
						}),
					).pipe(
						Effect.matchCause({
							onSuccess: () => AloneOutcome.Installed({ projectId }),
							onFailure: (cause) =>
								AloneOutcome.InstallFailed({ projectId, reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

const CHANNEL_FALLBACKS: Record<ReleaseChannel, ReadonlyArray<ReadonlyArray<string>>> = {
	release: [['release'], ['beta'], ['alpha']],
	beta: [['release', 'beta'], ['alpha']],
	alpha: [['release', 'beta', 'alpha']],
}

/** The newest version on the most stable channels an instance allows. `versions` are newest first. */
export const newestFor = (versions: ReadonlyArray<Version>, channel: ReleaseChannel) => {
	for (const channels of CHANNEL_FALLBACKS[channel]) {
		const version = versions.find((each) => channels.includes(each.versionType))
		if (version !== undefined) return version
	}
	return undefined
}

/** Whether a version is for one of the picked game versions and loaders; none picked takes any. */
export const matchesFilters = (version: Version, filters: NonNullable<Choosing['filters']>) => {
	const loaders = new Set(
		filters.loaders.flatMap((loader) => [...getCompatibleLoaderAliases(loader)]),
	)
	return (
		(filters.gameVersions.length === 0 ||
			version.gameVersions.some((each) => filters.gameVersions.includes(each))) &&
		(loaders.size === 0 ||
			version.loaders.some((loader) => loaders.has(normalizeLoaderAlias(loader))))
	)
}

/**
 * Picks which version of a project goes into an instance or a server, beside each one's changelog.
 * The parent owns `open` and `choosing`, installs on `Chose` and closes it on `Closed`.
 */
export const ChooseVersionModal = Html.component({
	name: 'ChooseVersionModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		/** Without one, every version fits. */
		target: Schema.optional(InstallTarget),
		choosing: Schema.NullOr(Choosing),
	}),
	model: Schema.Struct({
		search: Schema.String,
		/** Null until a version is clicked; the one that fits best shows meanwhile. */
		picked: Schema.NullOr(Schema.String),
		showIncompatible: Schema.Boolean,
	}),
	message: Message,
	events: ChooseVersionModalEvents,
	reads: { intl: I18n },
	queries: {
		versions: {
			query: GetProjectVersions,
			args: ({ props: { choosing } }) =>
				choosing === null ? undefined : { id: choosing.projectId },
		},
		tags: { query: GetTags, args: ({ props }) => (props.choosing?.filters ? {} : undefined) },
	},
})
	.make({
		init: () => ({ search: '', picked: null, showIncompatible: false }),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			ToggledIncompatible: ($) => $.evolve({ showIncompatible: !$.model.showIncompatible }),
			Picked: ($, { versionId }) => $.evolve({ picked: versionId }),
			ClickedInstall: ($, choice) =>
				$.evolve({ search: '', picked: null, showIncompatible: false }).emit(
					ChooseVersionModalEvents.Chose(choice),
				),
			Hid: ($) =>
				$.evolve({ search: '', picked: null, showIncompatible: false }).emit(
					ChooseVersionModalEvents.Closed(),
				),
		},
		view: (h, { search, picked, showIncompatible }) => {
			const intl = h.reads.intl
			const { target, choosing } = h.props
			const result = h.queries.versions
			const versions = AsyncResult.isSuccess(result)
				? result.value
						.filter(
							({ id }) => choosing?.onlyVersionId === undefined || id === choosing.onlyVersionId,
						)
						.toSorted((a, b) => DateTime.Order(b.datePublished, a.datePublished))
				: []
			const modpack = choosing?.projectType === 'modpack'
			const warned = choosing !== null && choosing.filters !== null
			const compatible = (version: Version) =>
				target === undefined ||
				modpack ||
				versionMatchesCompatibilityTarget(
					{ game_versions: version.gameVersions, loaders: version.loaders },
					{ ...target, projectType: choosing?.projectType },
				)
			const channel = target?.channel ?? 'release'
			const filters = choosing?.filters ?? null
			const filtered =
				filters !== null && filters.gameVersions.length + filters.loaders.length > 0
					? newestFor(
							versions.filter((version) => matchesFilters(version, filters)),
							channel,
						)
					: undefined
			const first =
				versions.find(({ id }) => id === choosing?.versionId) ??
				filtered ??
				newestFor(versions.filter(compatible), channel) ??
				versions[0]
			const selected = versions.find((version) => version.id === picked) ?? first
			const query = search.trim().toLowerCase()
			const shown = versions.filter(
				(version) =>
					(query === '' ||
						version.name.toLowerCase().includes(query) ||
						version.versionNumber.toLowerCase().includes(query) ||
						(warned &&
							[...version.loaders, ...version.gameVersions].some((value) =>
								value.toLowerCase().includes(query),
							))) &&
					(warned ||
						showIncompatible ||
						version.id === selected?.id ||
						version.id === first?.id ||
						compatible(version)),
			)
			const anyway = selected !== undefined && !compatible(selected)
			const needsLoader = !['resourcepack', 'datapack'].includes(choosing?.projectType ?? '')

			const row = (version: Version) => {
				const badge = !warned && !compatible(version)
				const name = version.versionNumber
				const incompatible = intl.formatMessage(messages.incompatible)
				return h.button
					.key(version.id)
					.attrs({
						type: 'button',
						role: 'option',
						'aria-selected': version.id === selected?.id ? 'true' : 'false',
					})
					.class(
						'flex h-10 shrink-0 cursor-pointer items-center rounded-xl border-none px-4 py-2.5 transition-colors',
						version.id === selected?.id ? 'bg-surface-5' : 'bg-transparent hover:bg-button-bg',
					)
					.on('click', Message.Picked({ versionId: version.id }))
					.children(
						h.div.class('flex w-full items-center justify-between gap-2').children(
							h.div.class('flex min-w-0 items-center gap-2').children(
								VersionChannelIndicator(h, {
									intl,
									channel: version.versionType,
									size: 'sm',
								}).class('shrink-0'),
								HoverTip(h, {
									key: `name:${version.id}`,
									text: name,
									labelled: false,
									class: 'min-w-0',
									trigger: h.span
										.class(
											'truncate font-semibold',
											version.id === selected?.id ? 'text-brand' : 'text-contrast',
										)
										.children(name),
								}),
							),
							badge &&
								h.span
									.class(
										'flex shrink-0 items-center rounded-full border border-solid border-brand-orange bg-highlight-orange p-1 text-sm font-medium text-brand-orange',
									)
									.children(
										HoverTip(h, {
											key: `incompatible:${version.id}`,
											text: incompatible,
											labelled: false,
											trigger: CircleAlertIcon(h)
												.class('size-4')
												.attrs({ role: 'img', 'aria-label': incompatible }),
										}),
									),
						),
					)
			}

			const loading = AsyncResult.isInitial(result)
			return NewModal(h, {
				key: 'choose-version',
				props: {
					open: h.props.open,
					width: '928px',
					maxWidth: '928px',
					noPadding: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					title:
						choosing !== null
							? h.div.class('flex items-center gap-3').children(
									choosing.iconUrl !== null &&
										Avatar(h, {
											key: 'icon',
											props: {
												src: choosing.iconUrl,
												alt: choosing.title,
												size: '3rem',
												tintBy: choosing.title,
											},
										}),
									h.span
										.class('text-lg font-extrabold text-contrast')
										.children(intl.formatMessage(messages.header)),
								)
							: undefined,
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
									h.div
										.attr('role', 'listbox')
										.attr('aria-label', intl.formatMessage(messages.header))
										.class(
											'flex flex-1 flex-col gap-1.5 overflow-y-auto px-4',
											modpack ? 'pb-4' : 'pb-16',
										)
										.children(
											shown.map(row),
											loading &&
												h.div
													.key('loading')
													.class('flex h-full flex-col items-center justify-center gap-2')
													.children(
														SpinnerIcon(h)
															.class('size-8 text-secondary')
															.attr('aria-hidden', 'true'),
														h.span
															.class('text-sm text-secondary')
															.children(intl.formatMessage(messages.loading)),
													),
											!loading &&
												shown.length === 0 &&
												h.div
													.key('none')
													.class('p-4 text-center text-sm text-secondary')
													.children(
														AsyncResult.isFailure(result)
															? causeMessage(result.cause)
															: intl.formatMessage(messages.none),
													),
										),
									!warned &&
										!modpack &&
										target !== undefined &&
										h.div
											.key('incompatible')
											.class(
												'pointer-events-none absolute bottom-0 left-0 right-0 flex h-24 flex-col items-center justify-end bg-gradient-to-b from-transparent to-bg-raised to-70% pb-3',
											)
											.children(
												Button(h, { type: 'quiet' })
													.class('pointer-events-auto')
													.on('click', Message.ToggledIncompatible())
													.children(
														(showIncompatible ? EyeOffIcon : EyeIcon)(h),
														intl.formatMessage(
															showIncompatible
																? messages.hideIncompatible
																: messages.showIncompatible,
														),
													),
											),
								),
								h.div.class('w-px shrink-0 bg-divider'),
								h.div
									.class('relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface-1')
									.attr('aria-live', 'polite')
									.children(
										selected === undefined
											? h.div
													.class(
														'flex flex-1 flex-col items-center justify-center gap-2 bg-bg text-secondary',
													)
													.children(
														loading
															? [
																	SpinnerIcon(h).class('size-6').attr('aria-hidden', 'true'),
																	h.span
																		.class('text-sm')
																		.children(intl.formatMessage(messages.loadingChangelog)),
																]
															: intl.formatMessage(messages.selectVersion),
													)
											: VersionDetails(h, {
													intl,
													version: selected,
													gameVersions: warned
														? (AsyncResult.isSuccess(h.queries.tags)
																? versionLabelsOf(
																		selected.gameVersions,
																		h.queries.tags.value.gameVersions,
																	)
																: selected.gameVersions
															).join(', ')
														: undefined,
												}),
									),
							),
						h.div
							.class(
								'flex w-full items-center gap-4 border-0 border-t border-solid border-surface-4 p-4',
							)
							.children(
								anyway &&
									h.div
										.key('warning')
										.class('mr-auto flex max-w-[55%] flex-1 items-center gap-2 text-orange')
										.children(
											TriangleAlertIcon(h).class('size-6 shrink-0'),
											h.span.children(
												warned && target !== undefined && !versions.some(compatible)
													? intl.formatMessage(messages.noneMatch, {
															compatibilityLabel: needsLoader
																? `${formatLoaderLabel(target.loader)} ${target.gameVersion}`
																: target.gameVersion,
														})
													: intl.formatMessage(messages.incompatibleWarning),
											),
										),
								h.div.class('ml-auto flex shrink-0 gap-2').children(
									Button(h, { type: 'outlined' })
										.on('click', Message.Hid())
										.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
									Button(h, {
										type: 'colored',
										color: anyway ? 'orange' : 'brand',
										disabled: selected === undefined,
									})
										.on('click', () =>
											selected === undefined
												? undefined
												: Message.ClickedInstall({
														versionId: selected.id,
														compatible: compatible(selected),
													}),
										)
										.children(
											DownloadIcon(h),
											anyway
												? intl.formatMessage(messages.installAnyway)
												: intl.formatMessage(messages.installVersion, {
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
	.pipe(Component.provide([GetProjectVersions.layer, GetTags.layer]))
