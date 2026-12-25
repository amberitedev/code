import { IconConfig, ModLoader, type ProjectType, ReleaseChannel } from '@amberite/contracts/engine'
import type { GameVersion, Version } from '@amberite/contracts/modrinth'
import { InstallCandidates } from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetOrganization,
	GetProject,
	GetProjectVersions,
	GetTeamMembers,
} from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import {
	IconEditorModal,
	randomIcon,
} from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { InstanceIconPicker } from '@amberite/ui/components/base/InstanceIconPicker'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ListStatus } from '@amberite/ui/components/base/ListStatus'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { InstanceIcon } from '../components/InstanceIcon.ts'
import { InstallProject } from '../content/install.ts'
import { ActionFailed } from '../playing/commands.ts'
import { drawIconFile, PickIcon, RecentIcons } from '../playing/icons.ts'
import { GameVersions } from '../playing/versions.ts'
import { AppRoute } from '../routes.ts'
import { ChosenIcon, CreateNewInstance, NewInstance } from '../shell/new-instance.ts'
import { ChooseVersionModal, InstallVersionAlone } from './ChooseVersionModal.ts'

const messages = defineMessages({
	header: { id: 'instances.content-install.header', defaultMessage: 'Install project' },
	instanceType: { id: 'instances.content-install.instance-type', defaultMessage: 'Instance type' },
	existingTab: {
		id: 'instances.content-install.existing-tab',
		defaultMessage: 'Existing instance',
	},
	newTab: { id: 'instances.content-install.new-tab', defaultMessage: 'New instance' },
	searchPlaceholder: {
		id: 'instances.content-install.search-placeholder',
		defaultMessage: 'Search instance',
	},
	showUnavailable: {
		id: 'instances.content-install.show-unavailable',
		defaultMessage: 'Show unavailable',
	},
	hideUnavailable: {
		id: 'instances.content-install.hide-unavailable',
		defaultMessage: 'Hide unavailable',
	},
	installedBadge: { id: 'instances.content-install.installed-badge', defaultMessage: 'Installed' },
	installButton: { id: 'instances.content-install.install-button', defaultMessage: 'Install' },
	incompatibleTooltip: {
		id: 'instances.content-install.incompatible-tooltip',
		defaultMessage:
			'This instance uses a different loader or game version than this project supports.',
	},
	compatibleCount: {
		id: 'instances.content-install.compatible-count',
		defaultMessage: '{count} compatible {count, plural, one {instance} other {instances}}',
	},
	noInstances: {
		id: 'instances.content-install.no-instances',
		defaultMessage: 'No compatible instances found',
	},
	name: { id: 'instances.content-install.name-label', defaultMessage: 'Name' },
	namePlaceholder: {
		id: 'instances.content-install.name-placeholder',
		defaultMessage: 'Enter instance name',
	},
	defaultName: {
		id: 'instances.content-install.default-name',
		defaultMessage: 'New instance ({number})',
	},
	loader: { id: 'instances.content-install.loader-label', defaultMessage: 'Loader' },
	unsupportedLoader: {
		id: 'instances.content-install.unsupported-loader-tooltip',
		defaultMessage: 'This project does not support this loader.',
	},
	gameVersionPlaceholder: {
		id: 'instances.content-install.game-version-placeholder',
		defaultMessage: 'Select game version',
	},
})

/** A project waiting for an instance to go into. `versionId` null installs the newest that fits. */
export const Picking = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.NullOr(Schema.String),
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	/** What the filters it was found with ask for, which a new instance starts on. */
	preferredLoader: Schema.optionalKey(Schema.String),
	preferredGameVersion: Schema.optionalKey(Schema.String),
})
export type Picking = typeof Picking.Type

/** What the picker needs of a Modrinth project, to install `versionId` or the newest that fits. */
export const pickingOf = (
	project: {
		readonly id: string
		readonly title: string
		readonly iconUrl?: string | null | undefined
		readonly projectType: string
	},
	versionId: string | null,
): Picking => ({
	projectId: project.id,
	versionId,
	title: project.title,
	iconUrl: project.iconUrl ?? null,
	projectType: project.projectType,
})

/** A game version and loader that a version of the project runs on together. */
interface InstallTarget {
	readonly game_version: string
	readonly loader: string
}

/** What `picking` can be installed on: one version's targets when it names one, else all of them. */
const targetsOf = (
	{ versionId }: Picking,
	versions: ReadonlyArray<Version>,
): ReadonlyArray<InstallTarget> => [
	...new Map(
		versions
			.filter(({ id }) => versionId === null || id === versionId)
			.flatMap(({ gameVersions, loaders }) =>
				gameVersions.flatMap((game_version) =>
					loaders.map((loader) => [`${game_version}/${loader}`, { game_version, loader }] as const),
				),
			),
	).values(),
]

/** The loaders a new instance can have, in the order the install dialog lists them. */
const LOADERS = [
	'vanilla',
	'fabric',
	'quilt',
	'neoforge',
	'forge',
] as const satisfies ReadonlyArray<ModLoader>

/**
 * The loaders a new instance for the project can have. Modrinth's `minecraft` and `datapack` need
 * none, so they stand for vanilla; shader loaders have no instance of their own.
 */
const supportedLoaders = (targets: ReadonlyArray<InstallTarget>) => {
	const named = new Set(
		targets.map(({ loader }) =>
			loader === 'minecraft' || loader === 'datapack' ? 'vanilla' : loader,
		),
	)
	return LOADERS.filter((loader) => named.has(loader))
}

const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E> | undefined) =>
	result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined

const Tab = Schema.Literals(['existing', 'new'])
type Tab = typeof Tab.Type

const draw = (fs: FileSystem.FileSystem, config: IconConfig, symbolAsset: string) =>
	Effect.map(
		drawIconFile(fs, config, symbolAsset),
		(path) => ({ path, config }) satisfies ChosenIcon,
	)

/** A random generated icon, drawn to a file. Answers null when there is none to pick. */
export class RandomizeNewIcon extends Command.Service<RandomizeNewIcon>()(
	'browse/RandomizeNewIcon',
	{
		args: { current: Schema.NullOr(IconConfig) },
		success: Schema.NullOr(ChosenIcon),
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(FileSystem.FileSystem, (fs) => ({ current }) => {
			const icon = randomIcon(current)
			return icon === undefined ? Effect.succeed(null) : draw(fs, icon.config, icon.symbolAsset)
		}),
	)
}

/** Draws an icon made in the icon editor to a file. */
class DrawNewIcon extends Command.Service<DrawNewIcon>()('browse/DrawNewIcon', {
	args: { config: IconConfig, symbolAsset: Schema.String },
	success: ChosenIcon,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			FileSystem.FileSystem,
			(fs) =>
				({ config, symbolAsset }) =>
					draw(fs, config, symbolAsset),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	Searched: { text: Schema.String },
	ToggledUnavailable: {},
	ClickedInstall: { instanceId: Schema.String },
	/** The candidates arrived; `none` of them is ready to take the project. */
	Listed: { none: Schema.Boolean },
	ClickedIncompatible: {
		instanceId: Schema.String,
		gameVersion: Schema.String,
		loader: Schema.String,
		channel: ReleaseChannel,
	},
	ChoseVersion: { versionId: Schema.String, compatible: Schema.Boolean },
	ClosedChooser: {},
	ChangedName: { name: Schema.String },
	PickedLoader: { loader: ModLoader },
	PickedGameVersion: { gameVersion: Schema.String },
	ToggledSnapshots: { on: Schema.Boolean },
	ClickedUploadIcon: {},
	ClickedRandomizeIcon: {},
	ClickedRemoveIcon: {},
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	GotIcon: { icon: Schema.NullOr(ChosenIcon) },
	IconFailed: { reason: Schema.String },
	ClickedCreate: {},
	Finished: {
		projectId: Schema.String,
		instanceId: Schema.String,
		failure: Schema.NullOr(Schema.String),
	},
	PickedTab: { tab: Tab },
	Hid: {},
	/** A link in it leaves the page, which then never hears that it finished hiding. */
	FollowedLink: {},
	/** It finished hiding, and only then forgets what it showed. */
	AfterHid: {},
})

export const InstallToInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** One install of a project into an instance, as the model lists them. */
const installOf = (projectId: string, instanceId: string) => `${projectId}/${instanceId}`

const defaultName = (intl: VIntl, instances: number) =>
	intl.formatMessage(messages.defaultName, { number: instances + 1 })

const engineType = (projectType: string): ProjectType =>
	projectType === 'shader'
		? 'shaderpack'
		: ((['mod', 'datapack', 'resourcepack', 'plugin'] as const).find(
				(type) => type === projectType,
			) ?? 'mod')

const drawing = {
	onSuccess: (icon: ChosenIcon | null) => Message.GotIcon({ icon }),
	onFailure: (error: ActionFailed) => Message.IconFailed({ reason: error.reason }),
}

/** What the dialog goes back to once it closed. */
const closed = {
	closing: false,
	search: '',
	hideUnavailable: false,
	tab: null,
	incompatible: null,
	name: null,
	loader: null,
	gameVersion: null,
	snapshots: null,
	icon: null,
	iconEditor: false,
	/** The instances say it themselves when the dialog opens again. */
	installed: [],
}

/** What the "New instance" tab shows, from what was changed in it and what the project supports. */
const newInstanceOf = (
	model: {
		readonly loader: ModLoader | null
		readonly gameVersion: string | null
		readonly snapshots: boolean | null
	},
	picking: Picking,
	targets: ReadonlyArray<InstallTarget>,
	gameVersions: ReadonlyArray<Pick<GameVersion, 'version' | 'versionType'>> | undefined,
) => {
	const own = [...new Set(targets.map((target) => target.game_version))]
	const known = gameVersions?.filter(({ version }) => own.includes(version))
	const releases = known?.filter(({ versionType }) => versionType === 'release')
	const preferred = own.find((version) => version === picking.preferredGameVersion)
	const snapshots =
		model.snapshots ??
		(preferred !== undefined &&
			releases !== undefined &&
			releases.length > 0 &&
			!releases.some(({ version }) => version === preferred))
	const all = known?.map(({ version }) => version) ?? own
	const loaders = supportedLoaders(targets)
	return {
		loaders,
		loader:
			model.loader ??
			loaders.find((loader) => loader === picking.preferredLoader) ??
			loaders[0] ??
			null,
		snapshots,
		hasReleases: releases !== undefined && releases.length > 0,
		gameVersions:
			snapshots || releases === undefined || releases.length === 0
				? all
				: releases.map(({ version }) => version),
		gameVersion: model.gameVersion ?? preferred ?? releases?.[0]?.version ?? all[0] ?? null,
	}
}

/**
 * Asks which of this machine's instances a project goes into, or makes a new one for it, when the
 * page it was found on has none. An instance it does not fit asks for a version to install anyway.
 * Open while `picking` is set; the parent clears it on `Closed`. A link opens it with
 * `showProject`, since no page the user was on says which project it is.
 */
export const InstallToInstanceModalNoDeps = Html.component({
	name: 'InstallToInstanceModal',
	props: Schema.Struct({
		picking: Schema.NullOr(Picking),
		showProject: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		closing: Schema.Boolean,
		search: Schema.String,
		hideUnavailable: Schema.Boolean,
		/** Null until a tab is picked or the instances are listed, which draws the new one's icon. */
		tab: Schema.NullOr(Tab),
		/** The instance the project does not fit, whose version is being chosen. */
		incompatible: Schema.NullOr(
			Schema.Struct({
				instanceId: Schema.String,
				gameVersion: Schema.String,
				loader: Schema.String,
				channel: ReleaseChannel,
			}),
		),
		// The new instance; null stands for the default, which waits for what the project supports.
		name: Schema.NullOr(Schema.String),
		loader: Schema.NullOr(ModLoader),
		gameVersion: Schema.NullOr(Schema.String),
		snapshots: Schema.NullOr(Schema.Boolean),
		icon: Schema.NullOr(ChosenIcon),
		iconEditor: Schema.Boolean,
		/** Installs under way, by `installOf`; they outlive the dialog. */
		installing: Schema.Array(Schema.String),
		/** Installs that finished while the dialog is open. */
		installed: Schema.Array(Schema.String),
	}),
	message: Message,
	events: InstallToInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		versions: {
			queryMany: GetProjectVersions,
			args: ({ props }) => (props.picking === null ? [] : [{ id: props.picking.projectId }]),
		},
		candidates: {
			queryMany: InstallCandidates,
			args: ({ props: { picking }, queries }) => {
				const versions = valueOf(queries.versions[0]?.result)
				return picking === null || versions === undefined
					? []
					: [
							{
								projectId: picking.projectId,
								projectType: engineType(picking.projectType),
								targets: targetsOf(picking, versions),
							},
						]
			},
			onChange: ([first]) => {
				const candidates = valueOf(first?.result)
				return candidates === undefined
					? undefined
					: Message.Listed({
							none: !candidates.some(({ compatible, installed }) => compatible && !installed),
						})
			},
		},
		gameVersions: {
			query: GameVersions,
			args: ({ props }) => (props.picking === null ? undefined : {}),
		},
		recentIcons: { query: RecentIcons, args: () => ({}) },
		project: {
			queryMany: GetProject,
			args: ({ props }) =>
				props.showProject === true && props.picking !== null
					? [{ id: props.picking.projectId }]
					: [],
		},
		organization: {
			queryMany: GetOrganization,
			args: ({ queries }) => {
				const id = valueOf(queries.project[0]?.result)?.organization
				return id ? [{ id }] : []
			},
		},
		team: {
			queryMany: GetTeamMembers,
			args: ({ queries }) => {
				const project = valueOf(queries.project[0]?.result)
				return project === undefined || project.organization ? [] : [{ id: project.team }]
			},
		},
	},
}).make({
	init: () => ({
		...closed,
		installing: [],
	}),
	update: {
		Searched: ($, { text }) => $.evolve({ search: text }),
		ToggledUnavailable: ($) => $.evolve({ hideUnavailable: !$.model.hideUnavailable }),
		ClickedInstall: ($, { instanceId }) => {
			const { picking } = $.props
			if (picking === null) return $.model
			const { projectId } = picking
			return $.evolve({
				installing: (ids) => [...ids, installOf(projectId, instanceId)],
			}).run(
				InstallProject.make({
					where: { _tag: 'Local' },
					instanceId,
					projectId,
					versionId: picking.versionId,
					projectType: picking.projectType,
				}).pipe(
					Command.map((outcome) =>
						Message.Finished({
							projectId,
							instanceId,
							failure: outcome._tag === 'InstallFailed' ? outcome.reason : null,
						}),
					),
				),
			)
		},
		Finished: ($, { projectId, instanceId, failure }) => {
			const install = installOf(projectId, instanceId)
			const done = $.evolve({ installing: (ids) => ids.filter((id) => id !== install) })
			return failure === null
				? // One that ends after the picker moved on has no row to mark.
					$.props.picking?.projectId === projectId
					? done.evolve({ installed: (ids) => [...ids, install] })
					: done
				: done.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
								text: failure,
								type: 'error',
							},
						}),
					)
		},
		Listed: ($, { none }) => {
			// The list also refreshes behind the dialog, which leaves it on its tab.
			if ($.model.tab !== null || $.props.picking === null) return $.model
			const tab =
				none &&
				supportedLoaders(targetsOf($.props.picking, valueOf($.queries.versions[0]?.result) ?? []))
					.length > 0
					? 'new'
					: 'existing'
			return $.evolve({ tab }).run(Command.match(RandomizeNewIcon.make({ current: null }), drawing))
		},
		PickedTab: ($, { tab }) =>
			$.model.tab === null
				? $.evolve({ tab }).run(Command.match(RandomizeNewIcon.make({ current: null }), drawing))
				: $.evolve({ tab }),
		ClickedIncompatible: ($, { instanceId, gameVersion, loader, channel }) =>
			$.evolve({ incompatible: { instanceId, gameVersion, loader, channel } }),
		ClosedChooser: ($) => $.evolve({ incompatible: null }),
		ChoseVersion: ($, { versionId, compatible }) => {
			const { picking } = $.props
			const { incompatible } = $.model
			if (picking === null || incompatible === null) return $.model
			const { projectId, projectType } = picking
			const { instanceId } = incompatible
			const at = { where: { _tag: 'Local' as const }, instanceId, projectId, versionId }
			const finished = (outcome: { readonly _tag: string; readonly reason?: string }) =>
				Message.Finished({
					projectId,
					instanceId,
					failure: outcome._tag === 'InstallFailed' ? (outcome.reason ?? '') : null,
				})
			const installing = $.evolve({
				incompatible: null,
				installing: (ids) => [...ids, installOf(projectId, instanceId)],
			})
			return compatible
				? installing.run(Command.map(InstallProject.make({ ...at, projectType }), finished))
				: installing.run(Command.map(InstallVersionAlone.make(at), finished))
		},
		ChangedName: ($, { name }) => $.evolve({ name }),
		PickedLoader: ($, { loader }) => $.evolve({ loader }),
		PickedGameVersion: ($, { gameVersion }) => $.evolve({ gameVersion }),
		ToggledSnapshots: ($, { on }) => $.evolve({ snapshots: on }),
		ClickedUploadIcon: ($) =>
			$.run(
				PickIcon.make().pipe(
					Command.map((path) =>
						Message.GotIcon({ icon: path === null ? null : { path, config: null } }),
					),
				),
			),
		ClickedRandomizeIcon: ($) =>
			$.run(
				Command.match(RandomizeNewIcon.make({ current: $.model.icon?.config ?? null }), drawing),
			),
		ClickedRemoveIcon: ($) => $.evolve({ icon: null }),
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.run(Command.match(DrawNewIcon.make({ config, symbolAsset }), drawing)),
		// No icon means none was picked, so the current one stays.
		GotIcon: ($, { icon }) => (icon === null ? $.model : $.evolve({ icon, iconEditor: false })),
		IconFailed: ($, { reason }) =>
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
		ClickedCreate: ($) => {
			const { picking } = $.props
			if (picking === null || $.model.closing) return $.model
			const targets = targetsOf(picking, valueOf($.queries.versions[0]?.result) ?? [])
			const { loader, loaders, gameVersion } = newInstanceOf(
				$.model,
				picking,
				targets,
				valueOf($.queries.gameVersions),
			)
			if (loader === null || gameVersion === null) return $.model
			const listed = valueOf($.queries.candidates[0]?.result) ?? []
			return $.evolve({ closing: true }).send(
				NewInstance,
				CreateNewInstance({
					request: {
						_tag: 'Custom',
						name: $.model.name ?? defaultName($.reads.intl, listed.length),
						gameVersion,
						loader,
						loaderVersion: loader === 'vanilla' ? null : 'latest',
						icon: $.model.icon,
						project: {
							projectId: picking.projectId,
							versionId: picking.versionId,
							title: picking.title,
							iconUrl: picking.iconUrl,
							projectType: picking.projectType,
							loaders,
							gameVersions: [...new Set(targets.map((target) => target.game_version))],
						},
					},
				}),
			)
		},
		Hid: ($) => $.evolve({ closing: true }),
		FollowedLink: ($) => $.evolve(closed).emit(InstallToInstanceModalEvents.Closed()),
		AfterHid: ($) =>
			$.model.closing ? $.evolve(closed).emit(InstallToInstanceModalEvents.Closed()) : $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { picking } = h.props
		const versions = h.queries.versions[0]?.result
		const targets = picking === null ? [] : targetsOf(picking, valueOf(versions) ?? [])
		const candidates = h.queries.candidates[0]?.result
		const unread =
			versions && AsyncResult.isFailure(versions)
				? causeMessage(versions.cause)
				: candidates && AsyncResult.isFailure(candidates)
					? causeMessage(candidates.cause)
					: undefined
		const loaded = valueOf(candidates) ?? []
		const installedHere = (instanceId: string) =>
			picking !== null && model.installed.includes(installOf(picking.projectId, instanceId))
		const installingHere = (instanceId: string) =>
			picking !== null && model.installing.includes(installOf(picking.projectId, instanceId))
		const query = model.search.toLowerCase()
		// Ready to install first, then installed, then incompatible, each by name.
		const rank = (candidate: (typeof loaded)[number]) =>
			!candidate.compatible ? 2 : candidate.installed || installedHere(candidate.id) ? 1 : 0
		const shown = loaded
			.filter(
				(candidate) =>
					!model.hideUnavailable ||
					(candidate.compatible && !candidate.installed && !installedHere(candidate.id)),
			)
			.filter((candidate) => query === '' || candidate.name.toLowerCase().includes(query))
			.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
		const compatible = loaded.filter((candidate) => candidate.compatible).length
		const incompatibleTip = intl.formatMessage(messages.incompatibleTooltip)
		const unavailableLabel = intl.formatMessage(
			model.hideUnavailable ? messages.showUnavailable : messages.hideUnavailable,
		)
		const row = (candidate: (typeof loaded)[number]) => {
			const installed = candidate.installed || installedHere(candidate.id)
			return h.div
				.key(candidate.id)
				.class(
					'flex items-center justify-between px-6 py-1.5',
					installed ? 'opacity-60' : 'hover:bg-surface-3',
				)
				.children(
					Tooltip(h, {
						key: `name:${candidate.id}`,
						text: candidate.compatible ? undefined : incompatibleTip,
						trigger: h.a
							.attr('href', AppRoute.InstanceContent.href({ params: { id: candidate.id } }))
							.class('flex min-w-0 items-center gap-2.5 overflow-hidden text-left')
							.on('click', Message.FollowedLink())
							.children(
								InstanceIcon(h, {
									key: `icon:${candidate.id}`,
									props: {
										instanceId: candidate.id,
										name: candidate.name,
										iconPath: candidate.icon_path,
										size: '2rem',
									},
								}),
								h.span
									.class('truncate font-semibold text-contrast hover:underline')
									.children(candidate.name),
							),
					}),
					installed
						? Button(h, { disabled: true }).children(
								CheckIcon(h),
								intl.formatMessage(messages.installedBadge),
							)
						: Tooltip(h, {
								key: `install:${candidate.id}`,
								text: candidate.compatible ? undefined : incompatibleTip,
								trigger: Button(h, {
									type: candidate.compatible ? 'base' : 'outlined',
									disabled: installingHere(candidate.id),
								})
									.class(
										!candidate.compatible &&
											'!text-orange [&>svg]:!text-orange !shadow-[inset_0_0_0_1px_var(--color-orange)]',
									)
									.on(
										'click',
										candidate.compatible
											? Message.ClickedInstall({ instanceId: candidate.id })
											: Message.ClickedIncompatible({
													instanceId: candidate.id,
													gameVersion: candidate.game_version,
													loader: candidate.loader,
													channel: candidate.update_channel,
												}),
									)
									.children(
										!candidate.compatible && TriangleAlertIcon(h),
										intl.formatMessage(
											installingHere(candidate.id)
												? commonMessages.installingLabel
												: messages.installButton,
										),
									),
							}),
				)
		}

		const organization = valueOf(h.queries.organization[0]?.result)
		const lead = valueOf(h.queries.team[0]?.result)?.find((member) => member.isOwner === true)?.user
		const owner = organization
			? {
					name: organization.name,
					iconUrl: organization.iconUrl,
					href: `https://modrinth.com/organization/${organization.slug}`,
					circle: false,
				}
			: lead && {
					name: lead.username,
					iconUrl: lead.avatarUrl,
					href: AppRoute.User.href({ params: { user: lead.username } }),
					circle: true,
				}
		const projectInfo = ({ projectId, title, iconUrl }: Picking) => {
			const href = AppRoute.Description.href({ params: { id: projectId } })
			return h.div
				.class('mx-6 mt-6 flex items-center gap-2.5 rounded-[20px] bg-surface-2 p-3')
				.children(
					h.a
						.attr('href', href)
						.class('shrink-0')
						.on('click', Message.FollowedLink())
						.children(
							h.div
								.class('size-14 shrink-0 overflow-hidden rounded-2xl border border-surface-5')
								.children(
									iconUrl !== null &&
										Avatar(h, {
											key: 'project-icon',
											props: { src: iconUrl, alt: title, size: '100%', noShadow: true },
										}),
								),
						),
					h.div.class('flex flex-col gap-1').children(
						h.a
							.attr('href', href)
							.class('font-semibold text-contrast hover:underline')
							.on('click', Message.FollowedLink())
							.children(title),
						owner !== undefined &&
							h.div.class('flex items-center gap-2 text-sm text-secondary').children(
								h.a
									.attr('href', owner.href)
									.class('flex items-center gap-1.5 text-inherit no-underline hover:underline')
									.on('click', Message.FollowedLink())
									.children(
										Avatar(h, {
											key: 'owner-icon',
											props: {
												src: owner.iconUrl ?? null,
												alt: owner.name,
												size: '1.25rem',
												circle: owner.circle,
												noShadow: true,
											},
										}),
										h.span.class('font-medium').children(owner.name),
									),
							),
					),
				)
		}

		const tabs: ReadonlyArray<Tab> =
			supportedLoaders(targets).length > 0 ? Tab.literals : ['existing']

		const tab = tabs.includes(model.tab ?? 'existing') ? (model.tab ?? 'existing') : 'existing'
		const label = (text: string) => h.span.class('font-semibold text-contrast').children(text)
		const name = model.name ?? defaultName(intl, loaded.length)

		const cancel = Button(h, { type: 'outlined' })
			.on('click', Message.Hid())
			.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton))

		const existingBody = () =>
			h.div
				.key('existing')
				.class('flex h-[400px] flex-col gap-3 overflow-y-auto bg-surface-2 py-4')
				.children(
					h.div.class('flex items-start gap-3 px-6').children(
						Input(h, {
							key: 'search',
							value: model.search,
							icon: SearchIcon,
							placeholder: intl.formatMessage(messages.searchPlaceholder),
							wrapperClass: 'flex-1',
							onInput: (value) => Message.Searched({ text: String(value ?? '') }),
						}),
						Tooltip(h, {
							key: 'unavailable',
							text: unavailableLabel,
							trigger: IconButton(h, { label: unavailableLabel, type: 'outlined' })
								.on('click', Message.ToggledUnavailable())
								.children(model.hideUnavailable ? EyeOffIcon(h) : EyeIcon(h)),
						}),
					),
					unread !== undefined
						? h.p.class('m-0 px-6 text-red').children(unread)
						: candidates === undefined || AsyncResult.isInitial(candidates)
							? ListStatus(h, { loading: true })
							: shown.length === 0
								? ListStatus(h, { empty: intl.formatMessage(messages.noInstances) })
								: h.div.class('flex flex-col gap-1').children(shown.map(row)),
				)

		const newBody = (picking: Picking) => {
			const made = newInstanceOf(model, picking, targets, valueOf(h.queries.gameVersions))
			return h.div
				.key('new')
				.class('flex flex-col gap-6 p-6')
				.children(
					InstanceIconPicker(h, {
						intl,
						picture: InstanceIcon(h, {
							key: 'new-icon',
							props: {
								instanceId: 'new-instance',
								name: '',
								iconPath: model.icon?.path ?? null,
								size: '100%',
								noShadow: true,
							},
						}),
						randomizing: h.isRunning(RandomizeNewIcon),
						onUpload: Message.ClickedUploadIcon(),
						onRemove: model.icon === null ? undefined : Message.ClickedRemoveIcon(),
						onRandomize: Message.ClickedRandomizeIcon(),
						onCustomize: Message.ToggledIconEditor({ open: true }),
					}),
					h.div.class('flex flex-col gap-2').children(
						label(intl.formatMessage(messages.name)),
						Input(h, {
							key: 'name',
							value: name,
							placeholder: intl.formatMessage(messages.namePlaceholder),
							onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
						}),
					),
					h.div.class('flex flex-col gap-2').children(
						label(intl.formatMessage(messages.loader)),
						SegmentedControl(h, {
							label: intl.formatMessage(messages.loader),
							items: LOADERS.map((loader) => {
								const supported = made.loaders.includes(loader)
								return {
									value: loader,
									label: formatLoaderLabel(loader),
									disabled: !supported,
									tooltip: supported ? undefined : intl.formatMessage(messages.unsupportedLoader),
								}
							}),
							value: made.loader,
							onSelect: (loader) => Message.PickedLoader({ loader }),
						}),
					),
					h.div.class('flex flex-col gap-2').children(
						label(intl.formatMessage(commonMessages.gameVersionLabel)),
						h.div.class('max-w-72').children(
							SearchableCombobox(h, {
								key: 'game-version',
								props: {
									options: made.gameVersions.map((version) => ({ value: version, label: version })),
									value: made.gameVersion,
									placeholder: intl.formatMessage(messages.gameVersionPlaceholder),
									emptyLabel: intl.formatMessage(commonMessages.noVersionsAvailableLabel),
									footer: made.hasReleases
										? {
												label: intl.formatMessage(
													made.snapshots
														? commonMessages.hideSnapshotsButton
														: commonMessages.showAllVersionsButton,
												),
												on: made.snapshots,
											}
										: undefined,
								},
								onEmit: {
									Selected: ({ value }) => Message.PickedGameVersion({ gameVersion: value }),
									FooterClicked: () => Message.ToggledSnapshots({ on: !made.snapshots }),
								},
							}),
						),
					),
				)
		}

		return NewModal(h, {
			props: {
				open: picking !== null && !model.closing,
				header: intl.formatMessage(messages.header),
				noPadding: true,
				scrollable: true,
				maxWidth: '560px',
				width: '560px',
				hasActions: true,
				actionsDivider: tab === 'existing',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: [
					h.props.showProject === true && picking !== null && projectInfo(picking),
					h.div.class('flex flex-col gap-2.5 p-6').children(
						h.span
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.instanceType)),
						SegmentedControl(h, {
							label: intl.formatMessage(messages.instanceType),
							items: tabs.map((value) => ({
								value,
								label: intl.formatMessage(
									value === 'existing' ? messages.existingTab : messages.newTab,
								),
							})),
							value: tab,
							onSelect: (tab) => Message.PickedTab({ tab }),
						}),
					),
					h.div.class('h-px bg-divider'),
					tab === 'existing' || picking === null ? existingBody() : newBody(picking),
					ChooseVersionModal(h, {
						key: 'incompatible',
						props: {
							open: model.incompatible !== null,
							target: model.incompatible ?? undefined,
							choosing:
								model.incompatible === null || picking === null
									? null
									: {
											projectId: picking.projectId,
											title: picking.title,
											iconUrl: picking.iconUrl,
											projectType: picking.projectType,
											onlyVersionId: picking.versionId ?? undefined,
											filters: { gameVersions: [], loaders: [] },
										},
						},
						onEmit: {
							Chose: ({ versionId, compatible }) => Message.ChoseVersion({ versionId, compatible }),
							Closed: () => Message.ClosedChooser(),
						},
					}),
					IconEditorModal(h, {
						key: 'icon-editor',
						props: {
							open: model.iconEditor,
							config: model.icon?.config ?? null,
							recents: valueOf(h.queries.recentIcons) ?? [],
							saving: h.isRunning(DrawNewIcon),
						},
						onEmit: {
							Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
							Hide: () => Message.ToggledIconEditor({ open: false }),
						},
					}),
				],
				actions:
					tab === 'existing'
						? h.div
								.key('existing')
								.class('flex items-center justify-between px-4 py-1')
								.children(
									h.div
										.class('flex items-center gap-1.5')
										.children(
											BoxIcon(h).class('size-5'),
											h.span.children(
												intl.formatMessage(messages.compatibleCount, { count: compatible }),
											),
										),
									cancel,
								)
						: h.div
								.key('new')
								.class('flex items-center justify-end gap-2')
								.children(
									cancel,
									Button(h, { type: 'colored', color: 'brand', disabled: name === '' })
										.on('click', Message.ClickedCreate())
										.children(DownloadIcon(h), intl.formatMessage(messages.installButton)),
								),
			},
		})
	},
})

export const InstallToInstanceModal = InstallToInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstallCandidates.layer,
			InstallProject.layer,
			InstallVersionAlone.layer,
			GameVersions.layer,
			RecentIcons.layer,
			RandomizeNewIcon.layer,
			DrawNewIcon.layer,
			PickIcon.layer,
			GetProject.layer,
			GetProjectVersions.layer,
			GetOrganization.layer,
			GetTeamMembers.layer,
		),
	),
)
