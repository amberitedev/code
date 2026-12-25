import type { Project, Version } from '@amberite/contracts/modrinth'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetDisclosures,
	GetLicenseText,
	GetOrganization,
	GetProject,
	GetProjectV3,
	GetProjectVersions,
	GetTags,
	GetTeamMembers,
	GetUser,
	GetVersion,
	GetVersionsV3,
} from '@amberite/client-runtime/queries/modrinth'
import { ClientSettings } from '@amberite/client-runtime/queries/settings/ClientSettings'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { renderHighlightedString } from '@amberite/shared/highlight'
import { renderString } from '@amberite/shared/markdown'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BackToParentLink } from '@amberite/ui/components/base/BackToParentLink'
import { VersionPage } from '@amberite/ui/components/version/VersionPage'
import { Card } from '@amberite/ui/components/base/Card'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ImageViewerEditor } from '@amberite/ui/components/image-viewer-editor/ImageViewerEditor'
import { ProjectPageDescription } from '@amberite/ui/components/project/ProjectPageDescription'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { ProjectPageHeader } from '@amberite/ui/components/project/ProjectPageHeader'
import {
	ProjectSidebarCompatibility,
	ProjectSidebarDetails,
	licenseHasText,
	ProjectSidebarLinks,
	ProjectSidebarServerInfo,
	ProjectSidebarTags,
} from '@amberite/ui/components/project/ProjectSidebar'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import BookmarkIcon from '@modrinth/assets/icons/bookmark.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ReportIcon from '@modrinth/assets/icons/report.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { InstallToPlayModal } from '../content/components/InstallToPlayModal.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import {
	SwitchTarget,
	SwitchVersion,
	SwitchVersionModal,
} from '../content/components/SwitchVersionModal.ts'
import {
	AlreadyInstalled,
	InstallModpack,
	InstallProject,
	ServerInstall,
	serverInstallOf,
} from '../content/install.ts'
import { JoinServerProject, playsServerProject, StopInstance } from '../playing/commands.ts'
import { BrowseHeader } from '../browse/BrowseHeader.ts'
import { AddServerToInstanceModal, ServerToAdd } from '../browse/AddServerToInstance.ts'
import { ServerPings } from '../playing/components/InstanceWorlds.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { InstallToInstanceModal, Picking, pickingOf } from '../browse/InstallToInstanceModal.ts'
import {
	collectingFor,
	pickedIds,
	PickForServer,
	ServerPicks,
	ServerPicksLayer,
	Unpick,
} from '../browse/serverPicks.ts'
import { ServerPicksBar } from '../browse/ServerPicksBar.ts'
import { CopyText } from '../CopyText.ts'
import { SERVER_SETUP_TYPES } from '../creation/ProjectSearch.ts'
import { couldNotSetUp, PrepareServerProject, serverLoadersFor } from '../creation/serverProject.ts'
import { AppRoute, SetupFrom } from '../routes.ts'
import { SetUpFromBrowse } from '../servers/components/SetUpFromBrowse.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { InstallServer, NewInstance, PickedProject } from '../shell/new-instance.ts'
import { ProjectCreators } from './ProjectCreators.ts'
import {
	type FilterType,
	type Filters,
	NO_FILTERS,
	ProjectVersions,
	versionLabelsOf,
} from './ProjectVersions.ts'
import { NEWEST_FIRST, VersionSort } from './version-list.ts'

const messages = defineMessages({
	description: { id: 'app.project.tab.description', defaultMessage: 'Description' },
	versions: { id: 'app.project.tab.versions', defaultMessage: 'Versions' },
	gallery: { id: 'app.project.tab.gallery', defaultMessage: 'Gallery' },
	moreOptions: { id: 'app.project.more-options', defaultMessage: 'More options' },
	projectActions: { id: 'app.project.actions.label', defaultMessage: 'Project actions' },
	comingSoon: { id: 'app.project.coming-soon', defaultMessage: 'Coming soon' },
	alreadyInstalled: {
		id: 'app.project.install-button.already-installed',
		defaultMessage: 'This project is already installed',
	},
	backToInstance: {
		id: 'app.project.install-context.back-to-instance',
		defaultMessage: 'Back to instance',
	},
	backToBrowse: {
		id: 'app.project.install-context.back-to-browse',
		defaultMessage: 'Back to discover',
	},
	switchVersion: {
		id: 'app.project.install-button.switch-version',
		defaultMessage: 'Switch version',
	},
	changelog: { id: 'project.version.changelog', defaultMessage: 'Changelog' },
	files: { id: 'project.version.files', defaultMessage: 'Files' },
	noChangelog: { id: 'project.version.no-changelog', defaultMessage: 'No changelog provided.' },
	installFailed: { id: 'project.install-failed', defaultMessage: 'Could not install {project}' },
	allVersions: { id: 'app.project.version.all-versions', defaultMessage: 'All versions' },
	installingVersion: { id: 'app.project.version.installing', defaultMessage: 'Installing' },
	downloadInBrowser: {
		id: 'app.project.version.download-in-browser',
		defaultMessage: 'Download in browser',
	},
	copied: { id: 'project.about.server.copied', defaultMessage: 'Copied!' },
	copiedText: {
		id: 'project.about.server.copiedText',
		defaultMessage: 'Server address copied to clipboard',
	},
	licenseTitle: { id: 'project.license.title', defaultMessage: 'License' },
	licenseError: {
		id: 'project.license.error',
		defaultMessage: 'License text could not be retrieved.',
	},
	licenseLoading: { id: 'project.license.loading', defaultMessage: 'Loading license text...' },
	refreshFailed: {
		id: 'app.project.versions.refresh-failed',
		defaultMessage: 'Could not refresh the versions',
	},
	notFound: { id: 'project.not-found', defaultMessage: 'Project not found' },
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
})

export const ProjectTab = Schema.Literals(['description', 'versions', 'version', 'gallery'])
export type ProjectTab = typeof ProjectTab.Type

const Message = UiSchema.TaggedEnum({
	ClickedInstall: { versionId: Schema.NullOr(Schema.String) },
	ClosedSetup: {},
	Prepared: { project: PickedProject },
	NotPrepared: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
	PickedForServer: { projectId: Schema.String },
	NotPicked: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
	ChangedInstallingPicks: { installing: Schema.Boolean },
	ConfirmedInstallToPlay: {},
	ClosedInstallToPlay: {},
	ClosedPicker: {},
	SetFilter: {
		type: Schema.Literals(['channel', 'gameVersion', 'platform', 'environment']),
		values: Schema.Array(Schema.String),
	},
	ToggledSnapshots: { value: Schema.Boolean, gameVersions: Schema.Array(Schema.String) },
	SearchedVersions: { search: Schema.String },
	SortedVersions: { sort: VersionSort },
	ClickedRefresh: {},
	Refreshed: {},
	ClickedSwitchVersion: { target: SwitchTarget },
	ClosedSwitchVersion: {},
	SwitchedPage: { page: Schema.Number },
	OpenedHref: { href: Schema.String },
	Navigated: {},
	ViewedImage: { id: Schema.String },
	ClosedViewer: {},
	ChangedContextMenu: { open: Schema.Boolean },
	ClickedCopyLink: {},
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
	AlreadyInstalled: AlreadyInstalled.fields,
	ClickedDuplicate: {},
	ClosedDuplicate: {},
	ClickedPlay: {},
	Played: {},
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { reason: Schema.String },
	ClickedBack: {},
	ChangedVersionMenu: { open: Schema.Boolean },
	ChangedMoreMenu: { open: Schema.Boolean },
	ClickedStop: { instanceId: Schema.String },
	Stopped: {},
	ClickedAddServer: { server: ServerToAdd },
	ClosedAddServer: {},
	ShowedLicense: {},
	HoveredLicense: {},
	ClosedLicense: {},
	ToggledDerivative: {},
	CopiedAddress: {},
	SearchedContent: { value: Schema.String },
})

/** Opens an app path, as a click on a table row does. */
class GoTo extends Command.Service<GoTo>()('project/GoTo', { args: { href: Schema.String } }) {
	static readonly layer = this.toLayer(
		Effect.map(
			Router.Router,
			(router) =>
				({ href }) =>
					router.navigate(href).pipe(Effect.asVoid),
		),
	)
}

/** Asks Modrinth for the project's versions again. */
class RefreshVersions extends Command.Service<RefreshVersions>()('project/RefreshVersions', {
	args: { id: Schema.String, versionIds: Schema.Array(Schema.String) },
	success: Message,
	invalidates: ({ id, versionIds }) => [
		GetProjectVersions.entry({ id }),
		GetVersionsV3.entry({ ids: versionIds }),
	],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Refreshed())))
}

const projectLink = (project: Project) =>
	`https://modrinth.com/${project.projectType}/${project.slug ?? project.id}`

const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E> | undefined) =>
	result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined

/** The last value a query had, which a failed refetch keeps. */
const lastOf = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
	Option.getOrUndefined(AsyncResult.value(result))

const idsOf = (versions: ReadonlyArray<Version> | undefined) =>
	versions?.map((version) => version.id) ?? []

/**
 * What the versions tab starts filtered by for an instance, as the old page's `g` and `l`
 * links did: its game version and, for a mod, its loader and the datapack loader.
 */
const instanceFilters = (
	instance: { readonly gameVersion: string; readonly loader: string } | undefined,
	project: Project | undefined,
): Filters => {
	if (instance === undefined || project === undefined) return NO_FILTERS
	const platform: Array<string> = []
	if (project.projectType === 'mod') {
		if (instance.loader !== 'vanilla') platform.push(instance.loader)
		if (instance.loader === 'vanilla' || project.loaders.includes('datapack'))
			platform.push('datapack')
	}
	return { channel: [], gameVersion: [instance.gameVersion], platform, environment: [] }
}

/**
 * A Modrinth project, `/project/:id` and its versions, a version and gallery. With an instance
 * (`i`, and `core` for a server's), its versions fit that instance and install into it. A server
 * project installs as an instance of its own and plays from here.
 */
export const ProjectPage = Html.component({
	name: 'ProjectPage',
	props: Schema.Struct({
		id: Schema.String,
		tab: ProjectTab,
		versionId: Schema.optional(Schema.String),
		instanceId: Schema.optional(Schema.String),
		coreId: Schema.optional(Schema.String),
		/** The server is set up with the project. */
		from: Schema.optional(SetupFrom),
		/** The history entry of the Browse page this was opened from. */
		browseIndex: Schema.optional(Schema.Number),
	}),
	model: Schema.Struct({
		installing: Schema.Boolean,
		/** What is picked for the server is being installed. */
		installingPicks: Schema.Boolean,
		/** What the server's setup is open with. */
		settingUp: Schema.NullOr(PickedProject),
		picking: Schema.NullOr(Picking),
		/** The server's modpack is not installed yet, while the user confirms its install. */
		installToPlay: Schema.NullOr(ServerInstall),
		duplicating: Schema.NullOr(AlreadyInstalled),
		minecraftRequired: Schema.Boolean,
		addingServer: Schema.NullOr(ServerToAdd),
		licenseOpen: Schema.Boolean,
		/** Set when the license is hovered or opened, so its text is fetched only for who asks. */
		licenseWanted: Schema.Boolean,
		derivativeExpanded: Schema.Boolean,
		/** The version page's content search, which the old page showed but never applied. */
		contentSearch: Schema.String,
		/** What the versions tab filters by, or null until it is touched, when the instance's apply. */
		filters: Schema.NullOr(
			Schema.Struct({
				channel: Schema.Array(Schema.String),
				gameVersion: Schema.Array(Schema.String),
				platform: Schema.Array(Schema.String),
				environment: Schema.Array(Schema.String),
			}),
		),
		/** Null until it is switched. */
		showSnapshots: Schema.NullOr(Schema.Boolean),
		search: Schema.String,
		sort: VersionSort,
		switching: Schema.NullOr(SwitchTarget),
		page: Schema.Number,
		viewing: Schema.NullOr(Schema.String),
		contextMenu: Schema.Boolean,
		versionMenu: Schema.Boolean,
		moreMenu: Schema.Boolean,
	}),
	restore: (model) => ({ ...model, installingPicks: false }),
	message: Message,
	reads: { intl: I18n, newInstance: NewInstance },
	queries: {
		project: { query: GetProject, args: ({ props }) => ({ id: props.id }) },
		projectV3: { query: GetProjectV3, args: ({ props }) => ({ id: props.id }) },
		instances: { query: LocalInstances, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
		disclosures: { query: GetDisclosures, args: ({ props }) => ({ id: props.id }) },
		organization: {
			queryMany: GetOrganization,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.project) && queries.project.value.organization
					? [{ id: queries.project.value.organization }]
					: [],
		},
		pings: {
			query: ServerPings,
			args: ({ queries }) => ({
				addresses: AsyncResult.isSuccess(queries.projectV3)
					? [queries.projectV3.value.minecraftJavaServer?.address ?? ''].filter(
							(address) => address !== '',
						)
					: [],
			}),
		},
		modpackVersion: {
			queryMany: GetVersion,
			args: ({ queries }) => {
				const content = valueOf(queries.projectV3)?.minecraftJavaServer?.content
				return content?.kind === 'modpack' ? [{ id: content.versionId }] : []
			},
		},
		modpackProject: {
			queryMany: GetProject,
			args: ({ queries }) => {
				const content = valueOf(queries.projectV3)?.minecraftJavaServer?.content
				return content?.kind === 'modpack' ? [{ id: content.projectId }] : []
			},
		},
		versionsV3: {
			queryMany: GetVersionsV3,
			// Not the project's own list, which a refresh of the versions leaves as it was.
			args: ({ queries }) => {
				const versions = lastOf(queries.versions)
				return versions === undefined ? [] : [{ ids: idsOf(versions) }]
			},
		},
		settings: { query: ClientSettings, args: () => ({}) },
		dependencyVersions: {
			queryMany: GetVersion,
			args: ({ props, queries }) =>
				dependenciesOf(props.versionId, valueOf(queries.versions)).flatMap((dependency) =>
					dependency.versionId ? [{ id: dependency.versionId }] : [],
				),
		},
		dependencyProjects: {
			queryMany: GetProject,
			args: ({ props, queries }) =>
				[
					...new Set([
						...dependenciesOf(props.versionId, valueOf(queries.versions)).flatMap((dependency) =>
							dependency.projectId ? [dependency.projectId] : [],
						),
						...queries.dependencyVersions.flatMap((entry) => {
							const version = valueOf(entry.result)
							return version === undefined ? [] : [version.projectId]
						}),
					]),
				].map((id) => ({ id })),
		},
		license: {
			queryMany: GetLicenseText,
			args: ({ model, queries }) =>
				model.licenseWanted &&
				AsyncResult.isSuccess(queries.project) &&
				licenseHasText(queries.project.value.license)
					? [{ id: queries.project.value.license.id }]
					: [],
		},
		tags: { query: GetTags, args: () => ({}) },
		instance: {
			queryMany: InstanceInfo,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		content: {
			queryMany: InstanceContent,
			// What a server has now says nothing about what it is set up with.
			args: ({ props }) =>
				props.instanceId === undefined || props.from !== undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		picks: { query: ServerPicks, args: ({ props }) => collectingFor(props) },
		versions: { query: GetProjectVersions, args: ({ props }) => ({ id: props.id }) },
		team: {
			queryMany: GetTeamMembers,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.project) ? [{ id: queries.project.value.team }] : [],
		},
	},
})
	.make({
		init: () => ({
			installing: false,
			installingPicks: false,
			settingUp: null,
			picking: null,
			installToPlay: null,
			duplicating: null,
			minecraftRequired: false,
			addingServer: null,
			licenseOpen: false,
			licenseWanted: false,
			derivativeExpanded: false,
			contentSearch: '',
			filters: null,
			showSnapshots: null,
			search: '',
			sort: NEWEST_FIRST,
			switching: null,
			page: 1,
			viewing: null,
			contextMenu: false,
			versionMenu: false,
			moreMenu: false,
		}),
		update: {
			SetFilter: ($, { type, values }) =>
				$.evolve({
					filters: {
						...($.model.filters ??
							instanceFilters(
								$.props.from === undefined ? valueOf($.queries.instance[0]?.result) : undefined,
								valueOf($.queries.project),
							)),
						[type]: values,
					},
					page: 1,
				}),
			ToggledSnapshots: ($, { value, gameVersions }) =>
				$.evolve({
					showSnapshots: value,
					filters: {
						...($.model.filters ??
							instanceFilters(
								$.props.from === undefined ? valueOf($.queries.instance[0]?.result) : undefined,
								valueOf($.queries.project),
							)),
						gameVersion: gameVersions,
					},
					page: 1,
				}),
			SearchedVersions: ($, { search }) => $.evolve({ search, page: 1 }),
			SortedVersions: ($, { sort }) => $.evolve({ sort, page: 1 }),
			ClickedRefresh: ($) =>
				$.run(
					RefreshVersions.make({
						id: $.props.id,
						versionIds: idsOf(lastOf($.queries.versions)),
					}).pipe(Command.afterRefetch('30 seconds')),
				),
			Refreshed: ($) =>
				AsyncResult.isFailure($.queries.versions)
					? $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: $.reads.intl.formatMessage(messages.refreshFailed),
									text: causeMessage($.queries.versions.cause),
									type: 'error',
								},
							}),
						)
					: $.model,
			ClickedSwitchVersion: ($, { target }) => $.evolve({ switching: target }),
			ClosedSwitchVersion: ($) => $.evolve({ switching: null }),
			SwitchedPage: ($, { page }) => $.evolve({ page }),
			OpenedHref: ($, { href }) =>
				$.run(GoTo.make({ href }).pipe(Command.map(() => Message.Navigated()))),
			Navigated: ($) => $.model,
			ViewedImage: ($, { id }) => $.evolve({ viewing: id }),
			ClosedViewer: ($) => $.evolve({ viewing: null }),
			ChangedContextMenu: ($, { open }) => $.evolve({ contextMenu: open }),
			ChangedVersionMenu: ($, { open }) => $.evolve({ versionMenu: open }),
			ChangedMoreMenu: ($, { open }) => $.evolve({ moreMenu: open }),
			ClickedCopyLink: ($) => {
				const project = $.queries.project
				return $.evolve({ contextMenu: false }).run(
					CopyText.make({
						text: AsyncResult.isSuccess(project) ? projectLink(project.value) : '',
					}).pipe(Command.map(() => Message.Navigated())),
				)
			},
			ClickedInstall: ($, { versionId }) => {
				const project = $.queries.project
				if (!AsyncResult.isSuccess(project)) return $.model
				const { id, title, projectType, iconUrl } = project.value
				const { instanceId, coreId, from } = $.props
				const target = valueOf($.queries.instance[0]?.result)
				const contentType = contentTypeOf(
					valueOf($.queries.projectV3)?.projectTypes ?? [projectType],
					projectType,
					from === undefined ? target?.loader : undefined,
				)
				if (from !== undefined) {
					const settingUp = setupProjectOf(
						project.value,
						contentType,
						versionId ??
							(contentType === 'modpack' ? (valueOf($.queries.versions)?.[0]?.id ?? null) : null),
						valueOf($.queries.organization[0]?.result)?.name ??
							valueOf($.queries.team[0]?.result)?.find(({ isOwner }) => isOwner)?.user.username,
					)
					return contentType === 'modpack'
						? $.evolve({ settingUp })
						: $.evolve({ installing: true }).run(
								PrepareServerProject.make({
									project: settingUp,
									channel: target?.updateChannel ?? 'release',
								}),
							)
				}
				const content = $.queries.content[0]?.result
				const installed =
					content !== undefined && AsyncResult.isSuccess(content)
						? content.value.find((row) => row.project_id === id)
						: undefined
				// An install adds a file beside the one there, so another version replaces it instead.
				if (instanceId !== undefined && installed !== undefined && versionId !== null)
					return $.evolve({ installing: true }).run(
						SwitchVersion.make({
							where: whereOf(coreId),
							instanceId,
							projectPath: installed.path,
							versionId,
							title,
						}).pipe(
							Command.map((outcome) =>
								outcome._tag === 'Failed'
									? Message.InstallFailed({ projectId: id, reason: outcome.reason })
									: Message.Installed({ projectId: id }),
							),
						),
					)
				const server = collectingFor($.props)
				if (server !== undefined) {
					const picks = valueOf($.queries.picks) ?? []
					if (picks.some(({ projectId }) => projectId === id))
						return $.run(
							Unpick.make({ ...server, projectId: id }).pipe(
								Command.map(() => Message.Navigated()),
							),
						)
					return target === undefined
						? $.model
						: $.evolve({ installing: true }).run(
								PickForServer.make({
									...server,
									project: {
										projectId: id,
										title,
										iconUrl: iconUrl ?? null,
										projectType: contentType,
									},
									target: {
										gameVersion: target.gameVersion,
										loader: target.loader,
										channel: target.updateChannel,
									},
									versionId,
								}),
							)
				}
				if (instanceId !== undefined)
					return $.evolve({ installing: true }).run(
						InstallProject.make({
							where: whereOf(coreId),
							instanceId,
							projectId: id,
							versionId,
							projectType,
						}),
					)
				const serverProject = AsyncResult.isSuccess($.queries.projectV3)
					? serverInstallOf($.queries.projectV3.value)
					: null
				if (serverProject?.content.kind === 'modpack')
					return $.evolve({ installToPlay: serverProject })
				if (serverProject !== null)
					return $.send(NewInstance, InstallServer({ server: serverProject }))
				if (projectType === 'modpack') {
					const versions = $.queries.versions
					const latest =
						versionId ?? (AsyncResult.isSuccess(versions) ? versions.value[0]?.id : undefined)
					return latest === undefined
						? $.model
						: $.evolve({ installing: true }).run(
								InstallModpack.make({
									projectId: id,
									versionId: latest,
									title,
									iconUrl: iconUrl ?? null,
									duplicate: false,
								}),
							)
				}
				return $.evolve({ picking: pickingOf(project.value, versionId) })
			},
			ClosedSetup: ($) => $.evolve({ settingUp: null }),
			Prepared: ($, { project }) => $.evolve({ installing: false, settingUp: project }),
			NotPrepared: ($, failure) =>
				$.evolve({ installing: false }).send(Notifications, couldNotSetUp($.reads.intl, failure)),
			PickedForServer: ($) => $.evolve({ installing: false }),
			NotPicked: ($, failure) =>
				$.evolve({ installing: false }).send(Notifications, couldNotSetUp($.reads.intl, failure)),
			ChangedInstallingPicks: ($, { installing }) => $.evolve({ installingPicks: installing }),
			ConfirmedInstallToPlay: ($) =>
				$.model.installToPlay === null
					? $.model
					: $.send(NewInstance, InstallServer({ server: $.model.installToPlay })),
			ClosedInstallToPlay: ($) => $.evolve({ installToPlay: null }),
			ClosedPicker: ($) => $.evolve({ picking: null }),
			AlreadyInstalled: ($, found) => $.evolve({ installing: false, duplicating: found }),
			ClickedDuplicate: ($) => {
				const found = $.model.duplicating
				if (found === null) return $.model
				const { projectId, versionId, title, iconUrl } = found
				return $.evolve({ installing: true }).run(
					InstallModpack.make({ projectId, versionId, title, iconUrl, duplicate: true }),
				)
			},
			ClosedDuplicate: ($) => $.evolve({ duplicating: null }),
			ClickedPlay: ($) =>
				$.run(
					JoinServerProject.make({
						// The page also opens by slug.
						projectId: valueOf($.queries.project)?.id ?? $.props.id,
					}).pipe(
						Command.match({
							onSuccess: () => Message.Played(),
							onFailure: (error) =>
								error._tag === 'MinecraftAccountRequired'
									? Message.NeededMinecraftAccount()
									: Message.FailedPlay({ reason: error.reason }),
						}),
					),
				),
			Played: ($) => $.model,
			ClickedBack: ($) => {
				const { instanceId, coreId, from, browseIndex } = $.props
				if (instanceId === undefined) return $.model
				if (browseIndex !== undefined)
					return $.run(
						Router.Retry.make({ attempt: { _tag: 'Go', index: browseIndex } }).pipe(Command.asNoop),
					)
				// Browse asks what to do with picks that are not installed yet.
				const toBrowse = from !== undefined || (valueOf($.queries.picks) ?? []).length > 0
				return $.run(
					Router.push(
						AppRoute,
						toBrowse
							? {
									_tag: 'Browse',
									params: { projectType: valueOf($.queries.project)?.projectType ?? 'modpack' },
									search: { i: instanceId, core: coreId, from },
								}
							: {
									_tag: coreId === undefined ? 'InstanceContent' : 'ServerManageContent',
									params: { id: instanceId },
									search: {},
								},
					).pipe(Command.asNoop),
				)
			},
			ClickedStop: ($, { instanceId }) =>
				$.run(
					StopInstance.make({ instanceId }).pipe(
						Command.match({
							onSuccess: () => Message.Stopped(),
							onFailure: (error) => Message.FailedPlay({ reason: error.reason }),
						}),
					),
				),
			Stopped: ($) => $.model,
			ClickedAddServer: ($, { server }) => $.evolve({ addingServer: server }),
			ClosedAddServer: ($) => $.evolve({ addingServer: null }),
			ShowedLicense: ($) => $.evolve({ licenseOpen: true, licenseWanted: true }),
			HoveredLicense: ($) => $.evolve({ licenseWanted: true }),
			ClosedLicense: ($) => $.evolve({ licenseOpen: false }),
			SearchedContent: ($, { value }) => $.evolve({ contentSearch: value }),
			CopiedAddress: ($) => {
				const address = AsyncResult.isSuccess($.queries.projectV3)
					? ($.queries.projectV3.value.minecraftJavaServer?.address ?? '')
					: ''
				return $.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.copied),
							text: $.reads.intl.formatMessage(messages.copiedText),
							type: 'success',
						},
					}),
				).run(CopyText.make({ text: address }).pipe(Command.map(() => Message.Navigated())))
			},
			ToggledDerivative: ($) => $.evolve({ derivativeExpanded: !$.model.derivativeExpanded }),
			NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
			ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
			FailedPlay: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.couldNotStart),
							text: reason,
							type: 'error',
						},
					}),
				),
			Installed: ($) => $.evolve({ installing: false }),
			InstallFailed: ($, { reason }) => {
				const project = $.queries.project
				return $.evolve({ installing: false }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.installFailed, {
								project: AsyncResult.isSuccess(project) ? project.value.title : '',
							}),
							text: reason,
							type: 'error',
						},
					}),
				)
			},
		},
		head: ({ queries }) => [
			Head.title(AsyncResult.isSuccess(queries.project) ? queries.project.value.title : 'Project'),
		],
		view: (h, model) => {
			const intl = h.reads.intl
			const { instanceId, coreId, from, browseIndex, tab } = h.props
			const target =
				instanceId === undefined
					? {}
					: {
							i: instanceId,
							...(coreId === undefined ? {} : { core: coreId }),
							...(from === undefined ? {} : { from }),
						}
			const search = { ...target, b: browseIndex }
			const content = h.queries.content[0]?.result
			const lastVersions = lastOf(h.queries.versions)
			const shownVersions =
				lastVersions === undefined ? h.queries.versions : AsyncResult.success(lastVersions)
			return AsyncResult.match(h.queries.project, {
				onInitial: () => PageLayout(h, { main: h.div, loading: true }),
				onFailure: () =>
					PageLayout(h, {
						main: EmptyState(h, {
							type: 'no-documents',
							heading: intl.formatMessage(messages.notFound),
						}),
					}),
				onSuccess: ({ value: project }) => {
					// What a server has now does not matter to its new setup.
					const installedRow =
						from === undefined && content !== undefined && AsyncResult.isSuccess(content)
							? content.value.find((row) => row.project_id === project.id)
							: undefined
					const installed = installedRow !== undefined
					const versionsV3 = h.queries.versionsV3[0]?.result
					const extraVersions = versionsV3 && lastOf(versionsV3)
					const team = valueOf(h.queries.team[0]?.result)
					const projectV3 = valueOf(h.queries.projectV3)
					const instance = valueOf(h.queries.instance[0]?.result)
					const gameVersions = valueOf(h.queries.tags)?.gameVersions ?? []
					const server =
						instanceId === undefined &&
						projectV3 !== undefined &&
						serverInstallOf(projectV3) !== null
					const serverInstance = !server
						? undefined
						: AsyncResult.isSuccess(h.queries.instances)
							? h.queries.instances.value.find(({ link }) => playsServerProject(link, project.id))
							: undefined
					// An instance made but still installing plays nothing yet, and needs no second install.
					const playable = serverInstance?.installStage === 'installed'
					const collecting = collectingFor(h.props)
					const picks = valueOf(h.queries.picks) ?? []
					const pick = picks.find(({ projectId }) => projectId === project.id)
					const picked = !installed && pickedIds(picks).has(project.id)
					// What another pick needs comes and goes with that pick.
					const needed = picked && pick === undefined
					const validating =
						model.installing && coreId !== undefined && project.projectType !== 'modpack'
					const installing =
						model.installing ||
						model.installingPicks ||
						h.reads.newInstance.installingServers.includes(project.id) ||
						(serverInstance !== undefined && !playable)
					const hrefs = {
						description: AppRoute.Description.href({ params: { id: project.id }, search }),
						versions: AppRoute.Versions.href({ params: { id: project.id }, search }),
						gallery: AppRoute.Gallery.href({ params: { id: project.id }, search }),
					}
					const currentHref =
						tab === 'version'
							? AppRoute.Version.href({
									params: { id: project.id, version: h.props.versionId ?? '' },
									search,
								})
							: hrefs[tab]
					const versionHref = (version: Version) =>
						AppRoute.Version.href({ params: { id: project.id, version: version.id }, search })
					const gallery = project.gallery
						.filter((image) => image.title !== MC_SERVER_BANNER_NAME)
						.sort((a, b) => a.ordering - b.ordering)
					const formatGalleryDate = useFormatDateTime(intl, {
						year: 'numeric',
						month: 'long',
						day: 'numeric',
					})
					const running =
						serverInstance !== undefined &&
						AsyncResult.isSuccess(h.queries.processes) &&
						h.queries.processes.value.some((process) => process.instanceId === serverInstance.id)
					const serverAddress = projectV3?.minecraftJavaServer?.address
					const serverContent = projectV3?.minecraftJavaServer?.content ?? null
					const modpackVersion = valueOf(h.queries.modpackVersion[0]?.result)
					const modpackProject = valueOf(h.queries.modpackProject[0]?.result)
					const pingOf = serverAddress ? valueOf(h.queries.pings)?.[serverAddress] : undefined
					const ownModpack = modpackProject?.id === project.id
					const modpackLinks =
						modpackProject !== undefined && modpackVersion !== undefined && !ownModpack
							? {
									project: AppRoute.Description.href({
										params: { id: modpackProject.id },
										search: {},
									}),
									version: AppRoute.Version.href({
										params: { id: modpackProject.id, version: modpackVersion.id },
										search: {},
									}),
								}
							: undefined
					const required =
						serverContent?.kind === 'modpack' && modpackProject !== undefined
							? {
									name: modpackProject.title,
									versionNumber: modpackVersion?.versionNumber ?? '',
									icon: modpackProject.iconUrl,
									custom: ownModpack,
									...(modpackVersion === undefined
										? {}
										: {
												downloadUrl: (
													modpackVersion.files.find((file) => file.primary) ??
													modpackVersion.files[0]
												)?.url,
											}),
								}
							: null
					const serverVersions =
						serverContent?.kind === 'modpack'
							? versionLabelsOf(modpackVersion?.gameVersions.slice(0, 1) ?? [], gameVersions).map(
									(label) => ({ label, recommended: false }),
								)
							: serverContent?.kind === 'vanilla'
								? [
										...versionLabelsOf(
											serverContent.recommendedGameVersion
												? [serverContent.recommendedGameVersion]
												: [],
											gameVersions,
										).map((label) => ({
											label,
											recommended: serverContent.supportedGameVersions.length > 0,
										})),
										...versionLabelsOf(serverContent.supportedGameVersions, gameVersions).map(
											(label) => ({ label, recommended: false }),
										),
									]
								: []
					const versionPage = (version: Version) => {
						const extra = extraVersions?.find((candidate) => candidate.id === version.id)
						const projects = h.queries.dependencyProjects.flatMap((entry) => {
							const found = valueOf(entry.result)
							return found === undefined ? [] : [found]
						})
						const versionsOfDependencies = h.queries.dependencyVersions.flatMap((entry) => {
							const found = valueOf(entry.result)
							return found === undefined ? [] : [found]
						})
						const dependencies = version.dependencies.map((dependency) => ({
							dependency,
							project: projects.find((candidate) => candidate.id === dependency.projectId),
							version: versionsOfDependencies.find(
								(candidate) => candidate.id === dependency.versionId,
							),
						}))
						const primaryFile = version.files.find((file) => file.primary) ?? version.files[0]
						const current =
							installed && (coreId !== undefined || installedRow?.version_id === version.id)
						const pickedVersion = pick?.versionId === version.id
						const formatBytes = useFormatBytes(intl)
						const label = installing
							? intl.formatMessage(
									validating ? commonMessages.validatingLabel : messages.installingVersion,
								)
							: pickedVersion
								? intl.formatMessage(commonMessages.selectedLabel)
								: current
									? intl.formatMessage(commonMessages.installedLabel)
									: installed
										? intl.formatMessage(commonMessages.switchToVersionButton)
										: intl.formatMessage(commonMessages.installButton)
						const button = Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: installing || current || (picked && !pickedVersion),
						})
							.on('click', Message.ClickedInstall({ versionId: version.id }))
							.children(
								current || pickedVersion
									? CheckIcon(h)
									: installed
										? ArrowLeftRightIcon(h)
										: DownloadIcon(h),
								label,
							)
						return VersionPage(h, {
							intl,
							version,
							gameVersions: versionLabelsOf(version.gameVersions, gameVersions),
							mrpackLoaders: extra?.mrpackLoaders,
							dependencies,
							enrichmentLoading: h.queries.dependencyProjects.some((entry) =>
								AsyncResult.isInitial(entry.result),
							),
							changelogHtml:
								version.changelog === undefined ||
								version.changelog === null ||
								version.changelog === ''
									? null
									: ProjectPageDescription(h, { html: renderHighlightedString(version.changelog) }),
							contentSearch: model.contentSearch,
							onContentSearch: (value) => Message.SearchedContent({ value }),
							dependencyLink: (context) =>
								context.version !== undefined
									? AppRoute.Version.href({
											params: { id: context.version.projectId, version: context.version.id },
											search,
										})
									: context.project !== undefined
										? AppRoute.Description.href({ params: { id: context.project.id }, search })
										: undefined,
							headerActions: [
								primaryFile?.url
									? Tooltip(h, {
											key: 'install-version',
											text: `${primaryFile.filename} (${formatBytes(primaryFile.size)})`,
											trigger: button,
										})
									: button,
								ActionMenu(h, {
									key: 'version-menu',
									label: intl.formatMessage(commonMessages.moreOptionsButton),
									open: model.versionMenu,
									onOpenChange: (open) => Message.ChangedVersionMenu({ open }),
									options: [
										{
											id: 'open-in-browser',
											label: intl.formatMessage(commonMessages.openInBrowserButton),
											icon: ExternalIcon,
											href: `https://modrinth.com/${project.projectType}/${project.slug ?? project.id}/version/${version.id}`,
										},
										{
											id: 'report',
											label: intl.formatMessage(commonMessages.reportButton),
											icon: ReportIcon,
											danger: true,
											href: `https://modrinth.com/report?item=version&itemID=${version.id}`,
										},
									],
									view: ({ button: trigger }) =>
										Tooltip(h, {
											key: 'version-more',
											text: intl.formatMessage(commonMessages.moreOptionsButton),
											trigger: trigger(
												IconButton(h, {
													label: intl.formatMessage(commonMessages.moreOptionsButton),
													type: 'outlined',
												}).children(MoreVerticalIcon(h).attr('aria-hidden', 'true')),
											),
										}),
								}),
							],
							supplementaryActions: (file) => [
								ButtonLink(h, { href: file.url, target: '_blank' })
									.attr('download', file.filename)
									.children(
										DownloadIcon(h).attr('aria-hidden', 'true'),
										intl.formatMessage(messages.downloadInBrowser),
									),
							],
						})
					}
					const serverButton = () =>
						running
							? Button(h, { type: 'colored', color: 'red', size: 'xl' })
									.key('stop')
									.on('click', Message.ClickedStop({ instanceId: serverInstance.id }))
									.children(StopCircleIcon(h), intl.formatMessage(commonMessages.stopButton))
							: Button(h, { type: 'colored', color: 'brand', size: 'xl', disabled: installing })
									.key('play')
									.on(
										'click',
										playable ? Message.ClickedPlay() : Message.ClickedInstall({ versionId: null }),
									)
									.children(
										PlayIcon(h),
										intl.formatMessage(
											installing ? commonMessages.installingLabel : commonMessages.playButton,
										),
									)
					const addServerButton = () =>
						Tooltip(h, {
							key: 'add-server',
							text: intl.formatMessage(commonMessages.addServerToInstanceButton),
							trigger: IconButton(h, {
								label: intl.formatMessage(commonMessages.addServerToInstanceButton),
								size: 'xl',
								disabled: serverAddress == null,
							})
								.on(
									'click',
									Message.ClickedAddServer({
										server: {
											projectId: project.id,
											name: project.title,
											address: serverAddress ?? '',
											contentKind: projectV3?.minecraftJavaServer?.content.kind ?? null,
										},
									}),
								)
								.children(PlusIcon(h)),
						})
					const installButton = () => {
						if (instance !== undefined && installedRow !== undefined && coreId === undefined)
							return (
								tab !== 'versions' &&
								tab !== 'version' &&
								Button(h, { size: 'xl' })
									.key('switch-version')
									.on(
										'click',
										Message.ClickedSwitchVersion({
											target: {
												path: installedRow.path,
												projectId: project.id,
												versionId: installedRow.version_id ?? '',
												title: project.title,
												iconUrl: project.iconUrl ?? null,
												projectType: installedRow.project_type,
												gameVersion: instance.gameVersion,
												loader: instance.loader,
											},
										}),
									)
									.children(ArrowLeftRightIcon(h), intl.formatMessage(messages.switchVersion))
							)
						const button = Button(h, {
							type: 'colored',
							color: 'brand',
							size: 'xl',
							disabled: installed || installing || needed,
						})
							.on('click', Message.ClickedInstall({ versionId: null }))
							.children(
								installed || (picked && !installing)
									? CheckIcon(h)
									: installing
										? SpinnerIcon(h).class('animate-spin')
										: DownloadIcon(h),
								intl.formatMessage(
									installed
										? commonMessages.installedLabel
										: installing
											? validating
												? commonMessages.validatingLabel
												: commonMessages.installingLabel
											: picked
												? commonMessages.selectedLabel
												: commonMessages.installButton,
								),
							)
						return installed
							? Tooltip(h, {
									key: 'installed',
									text: intl.formatMessage(messages.alreadyInstalled),
									trigger: button,
								})
							: button
					}
					return PageLayout(h, {
						// The old page's root div, so the page's own box sits as deep in the tree as it did.
						main: h.div.children(
							h.div.class('flex flex-col gap-4 p-6').children(
								instance !== undefined &&
									BrowseHeader(h, {
										key: 'install-header',
										props: {
											instance,
											coreId,
											from,
											addingServer: false,
											glides: false,
											...(browseIndex !== undefined || from !== undefined || picks.length > 0
												? { backLabel: intl.formatMessage(messages.backToBrowse) }
												: coreId === undefined
													? { backLabel: intl.formatMessage(messages.backToInstance) }
													: {}),
										},
										onEmit: { Back: () => Message.ClickedBack() },
									}),
								ActionMenu(h, {
									key: 'context',
									label: intl.formatMessage(messages.projectActions),
									open: model.contextMenu,
									onOpenChange: (open) => Message.ChangedContextMenu({ open }),
									options: [
										{
											id: 'install',
											label: intl.formatMessage(commonMessages.installButton),
											icon: DownloadIcon,
											onPick: Message.ClickedInstall({ versionId: null }),
										},
										{
											divided: true,
											id: 'open_link',
											label: intl.formatMessage(commonMessages.openInModrinthButton),
											icon: GlobeIcon,
											href: projectLink(project),
										},
										{
											id: 'copy_link',
											label: intl.formatMessage(commonMessages.copyLinkButton),
											icon: ClipboardCopyIcon,
											onPick: Message.ClickedCopyLink(),
										},
									],
									align: 'start',
									view: ({ context }) =>
										context(h.div).children(
											ProjectPageHeader(h, {
												intl,
												project,
												server:
													projectV3?.minecraftServer != null && projectV3.status !== 'draft'
														? {
																onlinePlayers:
																	projectV3.minecraftJavaServer?.ping?.data?.playersOnline ?? 0,
																statusOnline:
																	projectV3.minecraftJavaServer?.ping?.data !== undefined,
																recentPlays: projectV3.minecraftJavaServer?.verifiedPlays2w ?? 0,
															}
														: undefined,
												onCategory: (category) =>
													Message.OpenedHref({
														href: AppRoute.Browse.href({
															params: { projectType: server ? 'server' : project.projectType },
															search: { ...target, f: [`categories:${category}`] },
														}),
													}),
												actions: server
													? [
															serverButton(),
															addServerButton(),
															moreMenu(h, intl, project, server, model.moreMenu),
														]
													: [installButton(), moreMenu(h, intl, project, server, model.moreMenu)],
											}),
										),
								}),
								NavTabs(h, {
									key: 'tabs',
									props: {
										links: [
											{ label: intl.formatMessage(messages.description), href: hrefs.description },
											{
												label: intl.formatMessage(messages.versions),
												href: hrefs.versions,
												subpages: ['version'],
												shown: !server,
											},
											{
												label: intl.formatMessage(messages.gallery),
												href: hrefs.gallery,
												shown: project.gallery.length > 0,
											},
										],
										route: currentHref,
									},
								}),
								tab === 'description' &&
									Card(h, {
										key: 'description',
										slots: {
											default: ProjectPageDescription(h, { html: renderString(project.body) }),
										},
									}),
								tab === 'versions' &&
									AsyncResult.match(shownVersions, {
										onInitial: () => h.div,
										onFailure: ({ cause }) => h.p.class('text-red').children(causeMessage(cause)),
										onSuccess: ({ value }) =>
											ProjectVersions(h, {
												intl,
												project,
												versions: value,
												extras: new Map(
													(extraVersions ?? []).map((version) => [
														version.id,
														{
															environment: version.minecraftMod?.environment,
															mrpackLoaders: version.mrpackLoaders,
														},
													]),
												),
												showEnvironment:
													valueOf(h.queries.settings)?.featureFlags[
														'show_version_environment_column'
													] === true,
												gameVersions,
												filters:
													model.filters ??
													instanceFilters(from === undefined ? instance : undefined, project),
												page: model.page,
												search: model.search,
												sort: model.sort,
												showSnapshots: model.showSnapshots,
												refreshing: h.isRunning(RefreshVersions),
												versionHref,
												installed: installed && coreId === undefined,
												installedVersion: installedRow?.version_id ?? null,
												pickedVersion: pick?.versionId ?? null,
												installing: installing || needed || (installed && coreId !== undefined),
												on: {
													setFilter: (type: FilterType, values) =>
														Message.SetFilter({ type, values }),
													toggledSnapshots: (value, gameVersions) =>
														Message.ToggledSnapshots({ value, gameVersions }),
													searched: (search) => Message.SearchedVersions({ search }),
													sorted: (sort) => Message.SortedVersions({ sort }),
													refresh: Message.ClickedRefresh(),
													switchPage: (page) => Message.SwitchedPage({ page }),
													open: (version) => Message.OpenedHref({ href: versionHref(version) }),
													install: (version) => Message.ClickedInstall({ versionId: version.id }),
												},
											}),
									}),
								tab === 'version' &&
									AsyncResult.match(shownVersions, {
										onInitial: () => h.div,
										onFailure: ({ cause }) => h.p.class('text-red').children(causeMessage(cause)),
										onSuccess: ({ value }) => {
											const version = versionOf(h.props.versionId, value)
											return version === undefined
												? EmptyState(h, {
														type: 'no-documents',
														heading: intl.formatMessage(messages.notFound),
													})
												: h.div
														.class('flex flex-col')
														.children(
															BackToParentLink(h, { to: hrefs.versions }).children(
																intl.formatMessage(messages.allVersions),
															),
															versionPage(version),
														)
										},
									}),
								tab === 'gallery' &&
									h.div
										.class('grid w-full grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] gap-4')
										.children(
											gallery.map((image) =>
												Card(h, {
													key: image.url,
													props: { class: '!m-0 flex flex-col overflow-hidden !p-0' },
													slots: {
														default: [
															h.a
																.class('cursor-pointer')
																.on('click', Message.ViewedImage({ id: image.url }))
																.children(
																	h.img
																		.attrs({
																			src: image.url,
																			alt: image.title ?? '',
																			loading: 'lazy',
																			decoding: 'async',
																		})
																		.class('aspect-[2/1] w-full object-cover object-center'),
																),
															h.div
																.class('grow p-4')
																.children(
																	h.h3.children(image.title ?? ''),
																	image.description ?? '',
																),
															h.span
																.class('px-4 pb-4')
																.children(
																	CalendarIcon(h),
																	` ${formatGalleryDate(DateTime.toDateUtc(image.created))}`,
																),
														],
													},
												}),
											),
										),
								tab === 'gallery' &&
									ImageViewerEditor(h, {
										key: 'viewer',
										props: {
											items: gallery.map((image) => ({
												id: image.url,
												src: image.rawUrl,
												alt: image.title || 'Gallery image',
												...(image.title ? { title: image.title } : {}),
												...(image.description ? { description: image.description } : {}),
											})),
											activeId: model.viewing,
											editing: false,
											saving: false,
											editable: false,
										},
										onEmit: {
											Show: ({ id }) => Message.ViewedImage({ id }),
											Hide: () => Message.ClosedViewer(),
											RequestedEdit: () => undefined,
											FinishedEditing: () => undefined,
											Save: () => undefined,
											Failed: () => undefined,
										},
										slots: {
											actions: ButtonLink(h, {
												type: 'quiet',
												href: gallery.find((image) => image.url === model.viewing)?.rawUrl ?? '',
												target: '_blank',
											})
												.attr('aria-label', 'Open image in new tab')
												.class('!w-9 !rounded-full !p-0')
												.children(ExternalIcon(h).attr('aria-hidden', 'true')),
										},
									}),
								InstallToInstanceModal(h, {
									key: 'picker',
									props: { picking: model.picking },
									onEmit: { Closed: () => Message.ClosedPicker() },
								}),
								from !== undefined &&
									coreId !== undefined &&
									instanceId !== undefined &&
									SetUpFromBrowse(h, {
										key: 'set-up',
										props: { coreId, serverId: instanceId, from, project: model.settingUp },
										onEmit: { Closed: () => Message.ClosedSetup() },
									}),
								collecting !== undefined &&
									ServerPicksBar(h, {
										key: 'picks',
										props: {
											...collecting,
											leaving: false,
											covered: model.licenseOpen || model.viewing !== null,
										},
										onEmit: {
											ChangedInstalling: ({ installing }) =>
												Message.ChangedInstallingPicks({ installing }),
											Stayed: () => undefined,
										},
									}),
								model.installToPlay !== null &&
									InstallToPlayModal(h, {
										key: 'install-to-play',
										props: { install: model.installToPlay },
										onEmit: {
											Install: () => Message.ConfirmedInstallToPlay(),
											Closed: () => Message.ClosedInstallToPlay(),
										},
									}),
								instanceId !== undefined &&
									SwitchVersionModal(h, {
										key: 'switch-version-modal',
										props: {
											where: whereOf(coreId),
											instanceId,
											target: model.switching,
											locked: false,
										},
										onEmit: {
											Closed: () => Message.ClosedSwitchVersion(),
											PickedPack: () => undefined,
										},
									}),
								ModpackAlreadyInstalledModal(h, {
									key: 'duplicate',
									props: { found: model.duplicating },
									onEmit: {
										Duplicate: () => Message.ClickedDuplicate(),
										Closed: () => Message.ClosedDuplicate(),
									},
								}),
								NewModal(h, {
									key: 'license',
									props: {
										open: model.licenseOpen,
									},
									onEmit: { Hide: () => Message.ClosedLicense(), AfterHide: () => undefined },
									slots: {
										title: [
											Avatar(h, {
												key: 'license-icon',
												props: { src: project.iconUrl ?? null, alt: project.title, size: '32px' },
											}),
											h.span
												.class('text-lg font-extrabold text-contrast')
												.children(
													project.license.name ?? intl.formatMessage(messages.licenseTitle),
												),
										],
										body: licenseBody(h, intl, h.queries.license[0]?.result),
									},
								}),
								AddServerToInstanceModal(h, {
									key: 'add-server-modal',
									props: { adding: model.addingServer },
									onEmit: { Closed: () => Message.ClosedAddServer() },
								}),
								MinecraftRequiredModal(h, {
									key: 'minecraft-required',
									props: { open: model.minecraftRequired },
									onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
								}),
							),
						),
						sidebar: [
							server
								? ProjectSidebarServerInfo(h, {
										intl,
										address: serverAddress ?? '',
										requiredContent: required,
										versions: serverVersions,
										loaders: modpackVersion?.mrpackLoaders ?? [],
										ping: pingOf?.ping ?? undefined,
										statusOnline: pingOf != null,
										showPing: projectV3?.status !== 'draft' && pingOf != null,
										region: projectV3?.minecraftServer?.region,
										languages: projectV3?.minecraftServer?.languages ?? [],
										onCopy: Message.CopiedAddress(),
										onContentName:
											modpackLinks && Message.OpenedHref({ href: modpackLinks.project }),
										onContentVersion:
											modpackLinks && Message.OpenedHref({ href: modpackLinks.version }),
									})
								: ProjectSidebarCompatibility(h, {
										intl,
										project,
										projectV3,
										versionLabels: versionLabelsOf(project.gameVersions, gameVersions),
										onPlatform: () =>
											Message.OpenedHref({
												href: AppRoute.Browse.href({
													params: { projectType: project.projectType },
													search: target,
												}),
											}),
									}),
							ProjectSidebarLinks(h, { intl, project, projectV3 }),
							ProjectSidebarTags(h, { intl, project }),
							team !== undefined &&
								ProjectCreators(h, {
									props: {
										members: team,
										organization: valueOf(h.queries.organization[0]?.result) ?? null,
									},
								}),
							ProjectSidebarDetails(h, {
								intl,
								project,
								disclosures: (valueOf(h.queries.disclosures) ?? []).filter(
									(disclosure) => disclosure.deletedAt == null,
								),
								hideLicense: server,
								showFollowers: server,
								derivativeExpanded: model.derivativeExpanded,
								onLicense: Message.ShowedLicense(),
								onLicenseHover: Message.HoveredLicense(),
								onToggleDerivative: Message.ToggledDerivative(),
							}),
						],
					})
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				GetProject.layer,
				GetProjectV3.layer,
				LocalInstances.layer,
				GetProjectVersions.layer,
				GetTeamMembers.layer,
				GetDisclosures.layer,
				GetOrganization.layer,
				GetVersion.layer,
				GetVersionsV3.layer,
				GetUser.layer,
				ClientSettings.layer,
				ServerPings.layer,
				GetLicenseText.layer,
				InstanceInfo.layer,
				InstanceContent.layer,
				InstallProject.layer,
				SwitchVersion.layer,
				RefreshVersions.layer,
				InstallModpack.layer,
				JoinServerProject.layer,
				StopInstance.layer,
				Processes.layer,
				PrepareServerProject.layer,
				ServerPicksLayer,
				GetTags.layer,
				GoTo.layer,
				CopyText.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

const whereOf = (coreId: string | undefined) =>
	coreId === undefined
		? ({ _tag: 'Local' } as const)
		: ({ _tag: 'Core', coreId, name: coreId } as const)

/** The banner a server project keeps in its gallery, which the gallery tab skips. */
const MC_SERVER_BANNER_NAME = '__mc_server_banner__'

/** The license text, rendered as markdown, or what stands in while it loads or fails. */
const licenseBody = (
	h: H,
	intl: VIntl,
	result: AsyncResult.AsyncResult<{ readonly body: string }, unknown> | undefined,
) =>
	result !== undefined && AsyncResult.isSuccess(result) && result.value.body !== ''
		? ProjectPageDescription(h, { html: renderString(result.value.body) })
		: result !== undefined && (AsyncResult.isFailure(result) || AsyncResult.isSuccess(result))
			? ProjectPageDescription(h, { html: renderString(intl.formatMessage(messages.licenseError)) })
			: h.div.children(intl.formatMessage(messages.licenseLoading))

/**
 * What a server takes the project as. `types` tell a plugin or data pack from a mod, which v2 calls
 * them all; one that is both is a plugin on Paper.
 */
const contentTypeOf = (
	types: ReadonlyArray<string>,
	projectType: string,
	loader: string | undefined,
) =>
	loader === 'paper' && types.includes('plugin')
		? 'plugin'
		: (SERVER_SETUP_TYPES.find((type) => types.includes(type)) ?? projectType)

/** The project as what a server is set up with. */
const setupProjectOf = (
	project: Project,
	projectType: string,
	versionId: string | null,
	owner: string | undefined,
): PickedProject => ({
	projectId: project.id,
	versionId,
	title: project.title,
	iconUrl: project.iconUrl ?? null,
	...(owner === undefined ? {} : { owner }),
	projectType,
	loaders: serverLoadersFor(projectType, project.loaders),
	gameVersions: project.gameVersions,
})

/** The version a version page names, by id or number. */
const versionOf = (id: string | undefined, versions: ReadonlyArray<Version> | undefined) =>
	versions?.find((candidate) => candidate.id === id || candidate.versionNumber === id)

const dependenciesOf = (id: string | undefined, versions: ReadonlyArray<Version> | undefined) =>
	versionOf(id, versions)?.dependencies ?? []

/** The header's "more" menu: follow and save (not yet), Modrinth's page, and a report. */
const moreMenu = (h: H, intl: VIntl, project: Project, server: boolean, open: boolean) => {
	const label = intl.formatMessage(messages.moreOptions)
	const soon = intl.formatMessage(messages.comingSoon)
	return ActionMenu(h, {
		key: 'more',
		label,
		open,
		onOpenChange: (open) => Message.ChangedMoreMenu({ open }),
		options: [
			...(server
				? []
				: [
						{
							id: 'follow',
							label: intl.formatMessage(commonMessages.followButton),
							icon: HeartIcon,
							disabled: true,
							tooltip: soon,
						},
						{
							id: 'save',
							label: intl.formatMessage(commonMessages.saveButton),
							icon: BookmarkIcon,
							disabled: true,
							tooltip: soon,
						},
					]),
			{
				id: 'open-in-browser',
				label: intl.formatMessage(commonMessages.openInModrinthButton),
				icon: ExternalIcon,
				href: `https://modrinth.com/${server ? 'project' : project.projectType}/${project.slug ?? project.id}`,
			},
			{
				id: 'report',
				divided: true,
				label: intl.formatMessage(commonMessages.reportButton),
				icon: ReportIcon,
				danger: true,
				href: `https://modrinth.com/report?item=project&itemID=${project.id}`,
			},
		],
		view: ({ button }) =>
			button(
				IconButton(h, { label, type: 'quiet', size: 'xl' }).children(
					MoreVerticalIcon(h).attr('aria-hidden', 'true'),
				),
			),
	})
}
