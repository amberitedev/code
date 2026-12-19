import type { Project, Version } from '@amberite/contracts/modrinth'
import {
	InstanceContent,
	InstanceInfo,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetProject,
	GetProjectV3,
	GetProjectVersions,
	GetTeamMembers,
} from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { ProjectBackgroundGradient } from '@amberite/effect-ui/components/project/ProjectBackgroundGradient'
import { ProjectPageDescription } from '@amberite/effect-ui/components/project/ProjectPageDescription'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import { renderString } from '@modrinth/utils/parse.ts'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import {
	AlreadyInstalled,
	InstallModpack,
	InstallProject,
	InstallServerProject,
	serverInstallOf,
} from '../content/install.ts'
import { JoinServerProject, playsServerProject } from '../playing/commands.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { InstallToInstanceModal, Picking, pickingOf } from '../browse/InstallToInstanceModal.ts'
import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'

const messages = defineMessages({
	description: { id: 'project.tab.description', defaultMessage: 'Description' },
	versions: { id: 'project.tab.versions', defaultMessage: 'Versions' },
	gallery: { id: 'project.tab.gallery', defaultMessage: 'Gallery' },
	changelog: { id: 'project.version.changelog', defaultMessage: 'Changelog' },
	files: { id: 'project.version.files', defaultMessage: 'Files' },
	noChangelog: { id: 'project.version.no-changelog', defaultMessage: 'No changelog provided.' },
	noVersions: { id: 'project.versions.none', defaultMessage: 'No versions fit this instance.' },
	noGallery: { id: 'project.gallery.none', defaultMessage: 'This project has no images.' },
	installFailed: { id: 'project.install-failed', defaultMessage: 'Could not install {project}' },
	installed: { id: 'project.installed', defaultMessage: 'Installed {project}' },
	notFound: { id: 'project.not-found', defaultMessage: 'Project not found' },
	creators: { id: 'project.creators', defaultMessage: 'Creators' },
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
})

export const ProjectTab = Schema.Literals(['description', 'versions', 'version', 'gallery'])
export type ProjectTab = typeof ProjectTab.Type

const Message = UiSchema.TaggedEnum({
	ClickedInstall: { versionId: Schema.NullOr(Schema.String) },
	ClosedPicker: {},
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
})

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
	}),
	model: Schema.Struct({
		installing: Schema.Boolean,
		picking: Schema.NullOr(Picking),
		duplicating: Schema.NullOr(AlreadyInstalled),
		minecraftRequired: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		project: { query: GetProject, args: ({ props }) => ({ id: props.id }) },
		projectV3: { query: GetProjectV3, args: ({ props }) => ({ id: props.id }) },
		instances: { query: LocalInstances, args: () => ({}) },
		instance: {
			queryMany: InstanceInfo,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		content: {
			queryMany: InstanceContent,
			args: ({ props }) =>
				props.instanceId === undefined
					? []
					: [{ where: whereOf(props.coreId), instanceId: props.instanceId }],
		},
		versions: {
			query: GetProjectVersions,
			args: ({ props, queries }) => {
				const instance = queries.instance[0]?.result
				// Only a mod runs on the instance's loader; packs and shaders name their own, as in Browse.
				const mod =
					AsyncResult.isSuccess(queries.project) && queries.project.value.projectType === 'mod'
				return instance !== undefined && AsyncResult.isSuccess(instance)
					? {
							id: props.id,
							gameVersions: [instance.value.gameVersion],
							...(instance.value.loader === 'vanilla' || !mod
								? {}
								: { loaders: [instance.value.loader] }),
						}
					: { id: props.id }
			},
		},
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
			picking: null,
			duplicating: null,
			minecraftRequired: false,
		}),
		update: {
			ClickedInstall: ($, { versionId }) => {
				const project = $.queries.project
				if (!AsyncResult.isSuccess(project)) return $.model
				const { id, title, projectType, iconUrl } = project.value
				const { instanceId, coreId } = $.props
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
				const server = AsyncResult.isSuccess($.queries.projectV3)
					? serverInstallOf($.queries.projectV3.value)
					: null
				if (server !== null)
					return $.evolve({ installing: true }).run(InstallServerProject.make(server))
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
					JoinServerProject.make({ projectId: $.props.id }).pipe(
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
			Installed: ($) => {
				const project = $.queries.project
				return $.evolve({ installing: false }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.installed, {
								project: AsyncResult.isSuccess(project) ? project.value.title : '',
							}),
							type: 'success',
						},
					}),
				)
			},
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
			const { instanceId, coreId, tab } = h.props
			const search =
				instanceId === undefined
					? {}
					: { i: instanceId, ...(coreId === undefined ? {} : { core: coreId }) }
			const content = h.queries.content[0]?.result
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
					const installed =
						content !== undefined &&
						AsyncResult.isSuccess(content) &&
						content.value.some((row) => row.project_id === project.id)
					const team = h.queries.team[0]?.result
					const server =
						instanceId === undefined &&
						AsyncResult.isSuccess(h.queries.projectV3) &&
						serverInstallOf(h.queries.projectV3.value) !== null
					const serverInstance = !server
						? undefined
						: AsyncResult.isSuccess(h.queries.instances)
							? h.queries.instances.value.find(({ link }) => playsServerProject(link, project.id))
							: undefined
					// An instance made but still installing plays nothing yet, and needs no second install.
					const playable = serverInstance?.installStage === 'installed'
					return PageLayout(h, {
						...(project.color === undefined || project.color === null
							? {}
							: {
									background: ProjectBackgroundGradient(h, {
										project: { body: project.body, color: project.color },
									}),
								}),
						main: h.div.class('flex flex-col gap-4 p-6').children(
							Header(h, intl, project, {
								installed,
								installing: model.installing || (serverInstance !== undefined && !playable),
								playable,
							}),
							h.nav.class('flex gap-1').children(
								(
									[
										[
											'description',
											AppRoute.Description.href({ params: { id: project.id }, search }),
										],
										['versions', AppRoute.Versions.href({ params: { id: project.id }, search })],
										...(project.gallery.length === 0
											? []
											: [
													[
														'gallery',
														AppRoute.Gallery.href({ params: { id: project.id }, search }),
													] as const,
												]),
									] as const
								).map(([name, href]) =>
									h.a
										.key(name)
										.attr('href', href)
										.class(
											'rounded-full px-4 py-2 font-semibold no-underline',
											tab === name || (tab === 'version' && name === 'versions')
												? 'bg-brand-highlight text-brand'
												: 'text-primary hover:bg-button-bg',
										)
										.children(intl.formatMessage(messages[name])),
								),
							),
							tab === 'description' &&
								h.div
									.class('rounded-2xl bg-bg-raised p-6')
									.children(ProjectPageDescription(h, { html: renderString(project.body) })),
							tab === 'versions' &&
								AsyncResult.match(h.queries.versions, {
									onInitial: () => h.div,
									onFailure: ({ cause }) => h.p.class('text-red').children(causeMessage(cause)),
									onSuccess: ({ value }) =>
										value.length === 0
											? EmptyState(h, {
													type: 'empty-inbox',
													heading: intl.formatMessage(messages.noVersions),
												})
											: Versions(h, intl, project, value, search),
								}),
							tab === 'version' &&
								AsyncResult.match(h.queries.versions, {
									onInitial: () => h.div,
									onFailure: ({ cause }) => h.p.class('text-red').children(causeMessage(cause)),
									onSuccess: ({ value }) => {
										const version = value.find(
											(candidate) =>
												candidate.id === h.props.versionId ||
												candidate.versionNumber === h.props.versionId,
										)
										return version === undefined
											? EmptyState(h, {
													type: 'no-documents',
													heading: intl.formatMessage(messages.notFound),
												})
											: VersionView(h, intl, version, model.installing)
									},
								}),
							tab === 'gallery' &&
								(project.gallery.length === 0
									? EmptyState(h, {
											type: 'empty-inbox',
											heading: intl.formatMessage(messages.noGallery),
										})
									: h.div
											.class('grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-4')
											.children(
												[...project.gallery]
													.sort((a, b) => a.ordering - b.ordering)
													.map((image) =>
														h.figure
															.key(image.url)
															.class(
																'm-0 flex flex-col gap-2 overflow-hidden rounded-2xl bg-bg-raised',
															)
															.children(
																h.a
																	.attr('href', image.rawUrl)
																	.attr('target', '_blank')
																	.children(
																		h.img
																			.attr('src', image.url)
																			.attr('alt', image.title ?? project.title)
																			.class('aspect-video w-full object-cover'),
																	),
																(image.title ?? '') !== '' &&
																	h.figcaption
																		.class('px-4 pb-3')
																		.children(
																			h.span
																				.class('font-semibold text-contrast')
																				.children(image.title ?? ''),
																			(image.description ?? '') !== '' &&
																				h.p
																					.class('m-0 text-secondary')
																					.children(image.description ?? ''),
																		),
															),
													),
											)),
							InstallToInstanceModal(h, {
								key: 'picker',
								props: { picking: model.picking },
								onEmit: { Closed: () => Message.ClosedPicker() },
							}),
							ModpackAlreadyInstalledModal(h, {
								key: 'duplicate',
								props: { found: model.duplicating },
								onEmit: {
									Duplicate: () => Message.ClickedDuplicate(),
									Closed: () => Message.ClosedDuplicate(),
								},
							}),
							MinecraftRequiredModal(h, {
								key: 'minecraft-required',
								props: { open: model.minecraftRequired },
								onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
							}),
						),
						...(team === undefined || !AsyncResult.isSuccess(team)
							? {}
							: {
									sidebar: h.div.class('flex flex-col gap-3 p-4').children(
										h.h3
											.class('m-0 text-lg font-semibold text-contrast')
											.children(intl.formatMessage(messages.creators)),
										team.value.map((member) =>
											h.a
												.key(member.user.id)
												.attr(
													'href',
													AppRoute.User.href({ params: { user: member.user.username } }),
												)
												.class('flex items-center gap-2 text-primary hover:underline')
												.children(
													Avatar(h, {
														key: `member:${member.user.id}`,
														props: {
															src: member.user.avatarUrl ?? null,
															alt: member.user.username,
															size: '2rem',
															circle: true,
														},
													}),
													h.div
														.class('flex flex-col')
														.children(
															h.span.class('font-semibold').children(member.user.username),
															h.span.class('text-sm text-secondary').children(member.role),
														),
												),
										),
									),
								}),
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
				InstanceInfo.layer,
				InstanceContent.layer,
				InstallProject.layer,
				InstallModpack.layer,
				InstallServerProject.layer,
				JoinServerProject.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

const whereOf = (coreId: string | undefined) =>
	coreId === undefined
		? ({ _tag: 'Local' } as const)
		: ({ _tag: 'Core', coreId, name: coreId } as const)

const compact = (count: number) =>
	new Intl.NumberFormat(undefined, { notation: 'compact' }).format(count)

const formatDate = (date: DateTime.Utc) =>
	new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(DateTime.toEpochMillis(date))

const Header = (
	h: H,
	intl: VIntl,
	project: Project,
	{
		installed,
		installing,
		playable,
	}: { readonly installed: boolean; readonly installing: boolean; readonly playable: boolean },
) =>
	h.div.class('flex flex-wrap items-center gap-4').children(
		Avatar(h, {
			key: 'icon',
			props: { src: project.iconUrl ?? null, alt: project.title, size: '6rem', tintBy: project.id },
		}),
		h.div.class('flex min-w-0 flex-1 flex-col gap-1').children(
			h.h1.class('m-0 text-3xl font-extrabold text-contrast').children(project.title),
			h.p.class('m-0 text-secondary').children(project.description),
			h.div.class('flex flex-wrap items-center gap-3 text-secondary tabular-nums').children(
				h.span
					.class('flex items-center gap-1')
					.children(DownloadIcon(h).class('size-4'), compact(project.downloads)),
				h.span
					.class('flex items-center gap-1')
					.children(HeartIcon(h).class('size-4'), compact(project.followers)),
				project.categories.map((category) =>
					h.span
						.key(category)
						.class('rounded-full bg-button-bg px-2 py-0.5 text-sm font-semibold capitalize')
						.children(category),
				),
			),
		),
		playable
			? Button(h, { type: 'colored', color: 'brand', size: 'lg' })
					.on('click', Message.ClickedPlay())
					.children(PlayIcon(h), intl.formatMessage(commonMessages.playButton))
			: installed
				? Button(h, { type: 'outlined', size: 'lg', disabled: true }).children(
						CheckIcon(h),
						intl.formatMessage(commonMessages.installedLabel),
					)
				: Button(h, { type: 'colored', color: 'brand', size: 'lg', disabled: installing })
						.on('click', Message.ClickedInstall({ versionId: null }))
						.children(
							DownloadIcon(h),
							intl.formatMessage(
								installing ? commonMessages.installingLabel : commonMessages.installButton,
							),
						),
	)

const Versions = (
	h: H,
	intl: VIntl,
	project: Project,
	versions: ReadonlyArray<Version>,
	search: { readonly i?: string; readonly core?: string },
) =>
	h.div
		.class('flex flex-col divide-y divide-surface-4 overflow-hidden rounded-2xl bg-bg-raised')
		.children(
			versions.map((version) =>
				h.div
					.key(version.id)
					.class(
						'grid grid-cols-[minmax(0,2fr)_minmax(0,2fr)_8rem_auto] items-center gap-4 px-4 py-3',
					)
					.children(
						h.div.class('flex min-w-0 flex-col').children(
							h.a
								.attr(
									'href',
									AppRoute.Version.href({
										params: { id: project.id, version: version.id },
										search,
									}),
								)
								.class('truncate font-semibold text-contrast hover:underline')
								.children(version.name),
							h.span.class('truncate text-sm text-secondary').children(version.versionNumber),
						),
						h.div
							.class('flex min-w-0 flex-col text-sm text-secondary')
							.children(
								h.span.class('truncate capitalize').children(version.loaders.join(', ')),
								h.span.class('truncate').children(version.gameVersions.join(', ')),
							),
						h.span
							.class('text-sm text-secondary tabular-nums')
							.children(formatDate(version.datePublished)),
						Button(h, { type: 'outlined' })
							.on('click', Message.ClickedInstall({ versionId: version.id }))
							.children(DownloadIcon(h), intl.formatMessage(commonMessages.installButton)),
					),
			),
		)

const VersionView = (h: H, intl: VIntl, version: Version, installing: boolean) =>
	h.div.class('flex flex-col gap-4').children(
		h.div
			.class('flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-bg-raised p-6')
			.children(
				h.div
					.class('flex flex-col gap-1')
					.children(
						h.h2.class('m-0 text-2xl font-bold text-contrast').children(version.name),
						h.span
							.class('text-secondary')
							.children(
								`${version.versionNumber} · ${version.loaders.join(', ')} · ${version.gameVersions.join(', ')}`,
							),
					),
				Button(h, { type: 'colored', color: 'brand', disabled: installing })
					.on('click', Message.ClickedInstall({ versionId: version.id }))
					.children(DownloadIcon(h), intl.formatMessage(commonMessages.installButton)),
			),
		h.div
			.class('rounded-2xl bg-bg-raised p-6')
			.children(
				h.h3
					.class('m-0 mb-3 text-lg font-semibold text-contrast')
					.children(intl.formatMessage(messages.changelog)),
				(version.changelog ?? '') === ''
					? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.noChangelog))
					: ProjectPageDescription(h, { html: renderString(version.changelog ?? '') }),
			),
		h.div.class('flex flex-col gap-2 rounded-2xl bg-bg-raised p-6').children(
			h.h3
				.class('m-0 text-lg font-semibold text-contrast')
				.children(intl.formatMessage(messages.files)),
			version.files.map((file) =>
				h.a
					.key(file.url)
					.attr('href', file.url)
					.class('flex items-center gap-2 text-primary hover:underline')
					.children(DownloadIcon(h).class('size-4'), file.filename),
			),
		),
	)
