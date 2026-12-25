import {
	GetProjectV3,
	GetUser,
	GetUserCollections,
	GetUserOrganizations,
	GetUserProjects,
} from '@amberite/client-runtime/queries/modrinth'
import type { Collection, Project, ProjectV3 } from '@amberite/contracts/modrinth'
import { AutoLink } from '@amberite/ui/components/base/AutoLink'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderActions } from '@amberite/ui/components/base/page-header/page-header-actions'
import { PageHeaderBadgeItem } from '@amberite/ui/components/base/page-header/page-header-badge-item'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { SmartClickable } from '@amberite/ui/components/base/SmartClickable'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NormalPage } from '@amberite/ui/components/page/NormalPage'
import { ProjectCard } from '@amberite/ui/components/project/card/ProjectCard'
import { ProjectCardList } from '@amberite/ui/components/project/ProjectCardList'
import { UserBadges } from '@amberite/ui/components/user/UserBadges'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { useFormatNumber } from '@amberite/ui/composables/format-number'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { I18n } from '@amberite/ui/providers/i18n'
import {
	commonMessages,
	getProjectTypeTitleMessage,
	normalizeProjectType,
} from '@amberite/ui/utils/common-messages'
import { sortProjectTypes } from '@amberite/ui/utils/project-types'
import BadgeCheckIcon from '@modrinth/assets/icons/badge-check.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import LibraryIcon from '@modrinth/assets/icons/library.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ReportIcon from '@modrinth/assets/icons/report.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UserXIcon from '@modrinth/assets/icons/user-x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstallToInstanceModal, Picking, pickingOf } from '../browse/InstallToInstanceModal.ts'
import { AppRoute } from '../routes.ts'
import { CreateNewInstance, NewInstance } from '../shell/new-instance.ts'
import { PageLayout } from '../shell/page-layout.ts'

const SITE = 'https://modrinth.com'
const MODRINTH_USER_ID = '2REoufqX'
const OFFICIAL_ACCOUNT_IDS = [MODRINTH_USER_ID, 'GVFjtWTf']

const messages = defineMessages({
	notFound: { id: 'profile.error.not-found', defaultMessage: 'User not found' },
	loadFailed: {
		id: 'profile.error.load-description',
		defaultMessage: 'The user profile could not be loaded.',
	},
	officialAccount: {
		id: 'profile.official-account',
		defaultMessage: 'Official Modrinth account',
	},
	joined: { id: 'profile.label.joined', defaultMessage: 'Joined' },
	projectCount: {
		id: 'profile.label.project-count',
		defaultMessage: '{count, plural, one {project} other {projects}}',
	},
	downloadCount: {
		id: 'profile.label.download-count',
		defaultMessage: '{count, plural, one {download} other {downloads}}',
	},
	bioFallbackUser: { id: 'profile.bio.fallback.user', defaultMessage: 'A Modrinth user.' },
	bioFallbackCreator: {
		id: 'profile.bio.fallback.creator',
		defaultMessage: 'A Modrinth creator.',
	},
	collection: { id: 'profile.label.collection', defaultMessage: 'Collection' },
	collections: { id: 'project-type.collection.plural', defaultMessage: 'Collections' },
	organizations: { id: 'profile.label.organizations', defaultMessage: 'Organizations' },
	noProjects: { id: 'profile.label.no-projects', defaultMessage: 'This user has no projects!' },
	noCollections: {
		id: 'profile.label.no-collections',
		defaultMessage: 'This user has no collections!',
	},
	collectionProjects: {
		id: 'profile.collection.projects-count',
		defaultMessage: '{count, plural, one {# project} other {# projects}}',
	},
	officialBio: {
		id: 'profile.official-account.bio',
		defaultMessage:
			'The official user account of Modrinth. Get support at <support-link></support-link> or via email at <email></email>',
	},
	installToInstance: {
		id: 'app.user.project.install-to-instance',
		defaultMessage: 'Install to instance',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	Retried: {},
	ToggledMenu: { open: Schema.Boolean },
	ClickedCopy: { text: Schema.String },
	ClickedInstall: { projectId: Schema.String },
	ClosedPicker: {},
	Ignored: {},
})

/** Asks for the user and everything on their profile again. */
class RetryUser extends Command.Service<RetryUser>()('user/RetryUser', {
	args: { id: Schema.String },
	success: Message,
	invalidates: ({ id }) => [
		GetUser.entry({ id }),
		GetUserProjects.entry({ id }),
		GetUserOrganizations.entry({ id }),
		GetUserCollections.entry({ id }),
	],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Retried())))
}

const CopyText = Command.make('user/CopyText', { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(() => navigator.clipboard.writeText(text)).pipe(Effect.as(Message.Ignored())),
)

const compare = (a: string, b: string) => a.localeCompare(b)

// v2 calls plugins and data packs mods, so their loaders say what they are.
const PLUGIN_LOADERS = new Set([
	'bukkit',
	'bungeecord',
	'folia',
	'geyser',
	'paper',
	'purpur',
	'spigot',
	'sponge',
	'velocity',
	'waterfall',
])

/** What a project is, the type it is listed under first. */
const typesOf = ({ projectType, loaders }: Project): readonly [string, ...Array<string>] => {
	if (projectType !== 'mod') return [normalizeProjectType(projectType)]
	const isPlugin = (loader: string) => PLUGIN_LOADERS.has(loader)
	const [first, ...rest] = [
		...(loaders.includes('datapack') ? ['datapack'] : []),
		...(loaders.some(isPlugin) ? ['plugin'] : []),
		...(loaders.some((loader) => loader !== 'datapack' && !isPlugin(loader)) ? ['mod'] : []),
	]
	return first === undefined ? ['mod'] : [first, ...rest]
}

/** Published projects first, by downloads, then those waiting for review, then the rest by date. */
const projectOrder: Record<string, number> = {
	approved: 1,
	archived: 2,
	unlisted: 3,
	private: 4,
	processing: 5,
	withheld: 6,
	rejected: 7,
	draft: 8,
}
const sortProjects = (projects: ReadonlyArray<Project>) => {
	const orderOf = ({ status }: Project) => projectOrder[status] ?? 9
	const sinceOf = ({ status, queued, published }: Project) =>
		DateTime.toEpochMillis(status === 'processing' ? (queued ?? published) : published)
	return projects.toSorted(
		(first, second) =>
			orderOf(first) - orderOf(second) ||
			(orderOf(first) <= 4 ? second.downloads - first.downloads : sinceOf(second) - sinceOf(first)),
	)
}

/** "mods" in the address becomes "mod"; "collections" stays itself. */
const typeOfParam = (param: string | undefined) => {
	if (param === undefined || param === '') return null
	if (param === 'collection' || param === 'collections') return 'collection'
	return normalizeProjectType(param.endsWith('s') ? param.slice(0, -1) : param)
}

/** A project of the user's, with the button that installs it. A server, which has none, shows its stats. */
const projectCard = (
	h: Html.H<typeof Message.Type>,
	intl: VIntl,
	project: Project,
	{
		server,
		installing,
	}: {
		readonly server: ProjectV3 | undefined
		readonly installing: boolean
	},
) => {
	const types = typesOf(project)
	const linkTo = (id: string) => AppRoute.Description.href({ params: { id }, search: {} })
	const card = {
		key: project.id,
		intl,
		link: linkTo(project.id),
		iconUrl: project.iconUrl ?? null,
		tintBy: project.id,
		title: project.title,
		summary: project.description,
	}
	if (types[0] === 'server') {
		const java = server?.minecraftJavaServer
		const content = java?.content
		return ProjectCard(h, {
			...card,
			tags: project.categories,
			maxTags: 2,
			excludeLoaders: true,
			server: {
				online: java?.ping?.data?.playersOnline ?? 0,
				statusOnline: java?.ping?.data != null,
				recentPlays: java?.verifiedPlays2w ?? 0,
				region: server?.minecraftServer?.region,
				modpack:
					content?.kind === 'modpack' && content.projectName
						? {
								name: content.projectName,
								icon: content.projectIcon,
								custom: content.projectId === project.id,
								link: content.projectId === project.id ? undefined : linkTo(content.projectId),
							}
						: undefined,
			},
		})
	}
	const isModpack = project.projectType === 'modpack'
	const tags = [...project.categories, ...(isModpack ? ['mrpack'] : []), ...project.loaders]
	return ProjectCard(h, {
		...card,
		tags,
		allTags: [...tags, ...project.additionalCategories],
		downloads: project.downloads,
		followers: project.followers,
		date: DateTime.toEpochMillis(project.updated),
		dateType: 'updated',
		environment:
			isModpack || types.includes('mod')
				? environmentOf(project.clientSide, project.serverSide)
				: undefined,
		actions: Button(h, { type: 'outlined', color: 'brand', disabled: installing })
			.on('click', Message.ClickedInstall({ projectId: project.id }))
			.children(
				(installing ? SpinnerIcon : isModpack ? DownloadIcon : PlusIcon)(h).attr(
					'aria-hidden',
					'true',
				),
				intl.formatMessage(
					installing
						? commonMessages.installingLabel
						: isModpack
							? commonMessages.installButton
							: messages.installToInstance,
				),
			),
	})
}

/** A collection of the user's, as a card that opens it on the website. */
const collectionCard = (h: Html.H<typeof Message.Type>, intl: VIntl, collection: Collection) => {
	return SmartClickable(h, {
		class: 'h-full w-full',
		clickable: AutoLink(h, {
			to: `${SITE}/collection/${encodeURIComponent(collection.id)}`,
			linkClass: 'no-click-animation custom-focus-indicator rounded-xl no-outline',
		}),
		children: [
			h.div
				.key(collection.id)
				.class(
					'card-surface smart-clickable:outline-on-focus smart-clickable:highlight-on-hover flex h-full w-full flex-col gap-4 overflow-hidden p-4 text-left transition-all',
				)
				.children(
					h.div.class('grid grid-cols-[auto_1fr] gap-4').children(
						Avatar(h, {
							key: `collection:${collection.id}`,
							props: { src: collection.iconUrl ?? null, alt: '', size: '64px', noShadow: true },
						}),
						h.div
							.class('flex min-w-0 flex-col gap-2')
							.children(
								h.h2
									.class(
										'smart-clickable:underline-on-hover m-0 truncate text-lg font-semibold text-contrast',
									)
									.children(collection.name),
								h.div
									.class('flex items-center gap-1')
									.children(
										LibraryIcon(h).attr('aria-hidden', 'true'),
										intl.formatMessage(messages.collection),
									),
							),
					),
					h.div.class('grow text-primary').children(collection.description ?? ''),
					h.div.class('mt-auto flex flex-wrap items-center gap-4').children(
						h.div.class('flex items-center gap-1').children(
							BoxIcon(h),
							intl.formatMessage(messages.collectionProjects, {
								count: collection.projects.length,
							}),
						),
					),
				),
		],
	})
}

/** A Modrinth user, `/user/:user`, and their projects, narrowed by `/user/:user/:projectType`. */
export const UserPage = Html.component({
	name: 'UserPage',
	props: Schema.Struct({ user: Schema.String, projectType: Schema.optional(Schema.String) }),
	model: Schema.Struct({
		menuOpen: Schema.Boolean,
		picking: Schema.NullOr(Picking),
	}),
	message: Message,
	reads: { intl: I18n, newInstance: NewInstance },
	queries: {
		user: { query: GetUser, args: ({ props }) => ({ id: props.user }) },
		projects: { query: GetUserProjects, args: ({ props }) => ({ id: props.user }) },
		organizations: { query: GetUserOrganizations, args: ({ props }) => ({ id: props.user }) },
		collections: { query: GetUserCollections, args: ({ props }) => ({ id: props.user }) },
		servers: {
			queryMany: GetProjectV3,
			args: ({ queries: { projects } }) =>
				AsyncResult.isSuccess(projects)
					? projects.value
							.filter((project) => typesOf(project)[0] === 'server')
							.map(({ id }) => ({ id }))
					: [],
		},
	},
})
	.make({
		init: () => ({ menuOpen: false, picking: null }),
		update: {
			ClickedRetry: ($) => $.run(RetryUser.make({ id: $.props.user })),
			Retried: ($) => $.model,
			Ignored: ($) => $.model,
			ToggledMenu: ($, { open }) => $.evolve({ menuOpen: open }),
			ClickedCopy: ($, { text }) => $.evolve({ menuOpen: false }).run(CopyText.make({ text })),
			ClickedInstall: ($, { projectId }) => {
				const project = projectIn($.queries.projects, projectId)
				if (project === undefined) return $.model
				if (project.projectType === 'modpack')
					return $.send(NewInstance, CreateNewInstance({ request: { _tag: 'Modpack', projectId } }))
				const types = typesOf(project)
				return $.evolve({
					picking: pickingOf(
						{ ...project, projectType: types.includes('mod') ? 'mod' : types[0] },
						null,
					),
				})
			},
			ClosedPicker: ($) => $.evolve({ picking: null }),
		},
		head: ({ props }) => [Head.title(props.user)],
		view: (h, model) => {
			const intl = h.reads.intl
			const retry = () =>
				PageLayout(h, {
					main: h.div.class('w-full p-2').children(
						h.div.class('flex min-h-[24rem] items-center justify-center p-6').children(
							EmptyState(h, {
								icon: UserXIcon,
								heading: intl.formatMessage(messages.notFound),
								description: intl.formatMessage(messages.loadFailed),
								actions: [
									Button(h, { type: 'colored', color: 'brand' })
										.on('click', Message.ClickedRetry())
										.children(intl.formatMessage(commonMessages.retryButton)),
								],
							}),
						),
					),
				})
			const loading = () => PageLayout(h, { main: h.div, loading: true })
			return AsyncResult.match(h.queries.user, {
				onInitial: loading,
				onFailure: retry,
				onSuccess: ({ value: user }) => {
					// A profile still missing a part would say its user has none.
					if (
						AsyncResult.isInitial(h.queries.projects) ||
						AsyncResult.isInitial(h.queries.organizations) ||
						AsyncResult.isInitial(h.queries.collections) ||
						h.queries.servers.some(({ result }) => AsyncResult.isInitial(result))
					)
						return loading()
					const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
					const organizations = AsyncResult.isSuccess(h.queries.organizations)
						? h.queries.organizations.value
						: []
					const collections = AsyncResult.isSuccess(h.queries.collections)
						? h.queries.collections.value
						: []
					const servers = h.queries.servers.flatMap(({ result }) =>
						AsyncResult.isSuccess(result) ? [result.value] : [],
					)
					const isModrinthUser = user.id === MODRINTH_USER_ID
					const isOfficial = OFFICIAL_ACCOUNT_IDS.includes(user.id)
					const selected = typeOfParam(h.props.projectType)
					const downloads = projects.reduce((sum, project) => sum + project.downloads, 0)
					const types = new Set(projects.map((project) => typesOf(project)[0]))
					types.delete('project')
					if (collections.length > 0) types.add('collection')
					const tabTypes = sortProjectTypes(types)
					const filtered = sortProjects(projects).filter(
						(project) => selected === null || typesOf(project)[0] === selected,
					)
					const earliest: Partial<Record<string, number>> = {}
					for (const project of projects) {
						const published = DateTime.toEpochMillis(project.published)
						const [type] = typesOf(project)
						const before = earliest[type]
						if (before === undefined || published < before) earliest[type] = published
					}
					const links = [
						{
							label: intl.formatMessage(commonMessages.allProjectType),
							href: AppRoute.User.href({ params: { user: h.props.user } }),
						},
						...tabTypes.map((type) => ({
							label:
								type === 'collection'
									? intl.formatMessage(messages.collections)
									: intl.formatMessage(getProjectTypeTitleMessage(type), { count: 2 }),
							href: AppRoute.UserProjects.href({
								params: { user: h.props.user, projectType: `${type}s` },
							}),
						})),
					]
					const relative = useRelativeTime(intl)
					const joinedAt = DateTime.toEpochMillis(user.created)
					const counted = (value: string, label: string) =>
						h.span
							.class('inline-flex items-baseline gap-1')
							.children(h.span.children(value), h.span.children(label))
					const summary = isModrinthUser
						? null
						: (user.bio ?? '') !== ''
							? (user.bio ?? '')
							: intl.formatMessage(
									projects.length === 0 ? messages.bioFallbackUser : messages.bioFallbackCreator,
								)
					const compact = (value: number) =>
						new Intl.NumberFormat(intl.locale, {
							notation: 'compact',
							maximumFractionDigits: 1,
						}).format(value)
					const full = useFormatNumber(intl)
					const projectCount = intl.formatMessage(messages.projectCount, {
						count: projects.length,
					})
					const sidebarSection =
						'border-0 border-b border-solid border-(--brand-gradient-border) p-4'
					const showProjectsEmpty =
						selected !== 'collection' &&
						filtered.length === 0 &&
						(selected !== null || collections.length === 0)
					const sortedCollections = collections.toSorted(
						(first, second) =>
							DateTime.toEpochMillis(second.updated) - DateTime.toEpochMillis(first.updated) ||
							DateTime.toEpochMillis(second.created) - DateTime.toEpochMillis(first.created),
					)
					const organizationSection =
						organizations.length > 0 &&
						h.div.class(sidebarSection, 'flex flex-col gap-3').children(
							h.h2
								.class('m-0 text-lg font-semibold leading-none text-contrast')
								.children(intl.formatMessage(messages.organizations)),
							h.div.class('flex flex-wrap gap-2').children(
								organizations
									.toSorted((a, b) => compare(a.name, b.name))
									.map((organization) =>
										Tooltip(h, {
											key: organization.id,
											text: organization.name,
											trigger: h.a
												.attrs({
													href: `${SITE}/organization/${encodeURIComponent(organization.slug)}`,
													target: '_blank',
													rel: 'noopener noreferrer',
												})
												.class('inline-flex')
												.children(
													Avatar(h, {
														key: `org:${organization.id}`,
														props: {
															src: organization.iconUrl ?? null,
															alt: `Icon for ${organization.name}`,
															size: '3rem',
														},
													}),
												),
										}),
									),
							),
						)
					const badges = UserBadges(h, {
						intl,
						class: sidebarSection,
						facts: {
							role: user.role,
							badges: user.badges ?? 0,
							downloads,
							joinedAt,
							earliestProjectByType: earliest,
						},
					})
					return PageLayout(h, {
						sidebar: [organizationSection, badges],
						main: h.div.class('w-full p-2').children(
							InstallToInstanceModal(h, {
								key: 'picker',
								props: { picking: model.picking },
								onEmit: { Closed: () => Message.ClosedPicker() },
							}),
							NormalPage(h, {
								fullWidth: true,
								header: [
									PageHeader(h, {
										title: user.username,
										summary,
										leading: [
											Avatar(h, {
												key: 'avatar',
												props: {
													src: user.avatarUrl ?? null,
													alt: user.username,
													size: isModrinthUser ? '64px' : '96px',
													tintBy: user.username,
													circle: true,
												},
											}),
										],
										badges: isOfficial
											? [
													PageHeaderBadgeItem(h, {
														key: 'official',
														icon: BadgeCheckIcon,
														iconProps: { fill: 'var(--color-brand-highlight)' },
														tooltip: intl.formatMessage(messages.officialAccount),
														class: 'border-brand-highlight bg-brand-highlight text-brand!',
														children: [intl.formatMessage(messages.officialAccount)],
													}),
												]
											: undefined,
										summarySlot: isModrinthUser
											? [
													IntlFormatted(h, {
														intl,
														messageId: messages.officialBio,
														tags: {
															'support-link': () =>
																h.a
																	.attrs({
																		href: 'https://support.modrinth.com',
																		target: '_blank',
																		rel: 'noopener noreferrer',
																	})
																	.class('text-link hover:underline')
																	.children('https://support.modrinth.com'),
															email: () =>
																h.a
																	.attrs({
																		href: 'mailto:support@modrinth.com',
																		target: '_blank',
																		rel: 'noopener noreferrer',
																	})
																	.class('text-link hover:underline')
																	.children('support@modrinth.com'),
														},
													}),
												]
											: undefined,
										metadata: isModrinthUser
											? undefined
											: [
													PageHeaderMetadata(h).children(
														PageHeaderMetadataItem(h, {
															key: 'projects',
															icon: BoxIcon,
															tooltip:
																compact(projects.length) === full(projects.length)
																	? undefined
																	: `${full(projects.length)} ${projectCount}`,
															children: [counted(compact(projects.length), projectCount)],
														}),
														PageHeaderMetadataItem(h, {
															key: 'downloads',
															icon: DownloadIcon,
															tooltip: full(downloads),
															children: [
																counted(
																	compact(downloads),
																	intl.formatMessage(messages.downloadCount, { count: downloads }),
																),
															],
														}),
														PageHeaderMetadataItem(h, {
															key: 'joined',
															icon: CalendarIcon,
															tooltip: new Intl.DateTimeFormat(intl.locale, {
																dateStyle: 'long',
																timeStyle: 'short',
															}).format(joinedAt),
															children: [
																h.span.children(
																	`${intl.formatMessage(messages.joined)} ${relative(joinedAt)}`,
																),
															],
														}),
													),
												],
										actions: [
											PageHeaderActions(h).children(
												ActionMenu(h, {
													key: 'more',
													label: intl.formatMessage(commonMessages.moreOptionsButton),
													open: model.menuOpen,
													onOpenChange: (open) => Message.ToggledMenu({ open }),
													options: [
														{
															id: 'report',
															label: intl.formatMessage(commonMessages.reportButton),
															icon: ReportIcon,
															danger: true,
															href: `${SITE}/report?item=user&itemID=${encodeURIComponent(user.id)}`,
														},
														{
															id: 'copy-id',
															label: intl.formatMessage(commonMessages.copyIdButton),
															icon: ClipboardCopyIcon,
															onPick: Message.ClickedCopy({ text: user.id }),
														},
														{
															id: 'copy-permalink',
															label: intl.formatMessage(commonMessages.copyPermalinkButton),
															icon: ClipboardCopyIcon,
															onPick: Message.ClickedCopy({ text: `${SITE}/user/${user.id}` }),
														},
													],
													view: ({ button }) =>
														Tooltip(h, {
															key: 'more',
															text: intl.formatMessage(commonMessages.moreOptionsButton),
															trigger: button(
																IconButton(h, {
																	label: intl.formatMessage(commonMessages.moreOptionsButton),
																	type: 'quiet',
																	size: 'xl',
																}).children(MoreVerticalIcon(h).attr('aria-hidden', 'true')),
															),
														}),
												}),
											),
										],
									}),
								],
								children: [
									links.length > 2 &&
										NavTabs(h, {
											key: 'tabs',
											props: {
												links,
												route:
													h.props.projectType === undefined
														? AppRoute.User.href({ params: { user: h.props.user } })
														: AppRoute.UserProjects.href({
																params: { user: h.props.user, projectType: h.props.projectType },
															}),
												replace: true,
												pageNav: true,
											},
										}),
									h.div.class('flex flex-col gap-3').children(
										selected !== 'collection' &&
											filtered.length > 0 &&
											ProjectCardList(h, { layout: 'list' }).children(
												filtered.map((project) =>
													projectCard(h, intl, project, {
														installing: h.reads.newInstance.startingModpacks.includes(project.id),
														server: servers.find(({ id }) => id === project.id),
													}),
												),
											),
										showProjectsEmpty &&
											EmptyState(h, {
												type: 'empty',
												heading: intl.formatMessage(messages.noProjects),
											}),
										(selected === null || selected === 'collection') &&
											ProjectCardList(h, { layout: 'grid' }).children(
												sortedCollections.map((collection) => collectionCard(h, intl, collection)),
											),
										selected === 'collection' &&
											collections.length === 0 &&
											EmptyState(h, {
												icon: LibraryIcon,
												heading: intl.formatMessage(messages.noCollections),
											}),
									),
								],
							}),
						),
					})
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				GetUser.layer,
				GetUserProjects.layer,
				GetUserOrganizations.layer,
				GetUserCollections.layer,
				GetProjectV3.layer,
				RetryUser.layer,
			),
		),
	)

const projectIn = (
	projects: AsyncResult.AsyncResult<ReadonlyArray<Project>, unknown>,
	projectId: string,
) =>
	AsyncResult.isSuccess(projects) ? projects.value.find(({ id }) => id === projectId) : undefined

type Side = 'required' | 'optional' | 'unsupported' | 'unknown'

/** A v2 project's sides as the v3 environment the cards name, as Modrinth maps them. */
const environmentOf = (client: Side, server: Side): string | undefined => {
	const runs = (side: Side) => side === 'required' || side === 'optional'
	if (client === 'required' && server === 'required') return 'client_and_server'
	if (client === 'required' && server === 'optional') return 'client_only_server_optional'
	if (client === 'optional' && server === 'required') return 'server_only_client_optional'
	if (runs(client) && runs(server)) return 'client_or_server'
	if (runs(client)) return 'client_only'
	if (runs(server)) return 'server_only'
	return undefined
}
