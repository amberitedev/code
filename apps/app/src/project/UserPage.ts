import { WatchAccounts } from '@amberite/client-runtime/queries/desktop'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import {
	GetUser,
	GetUserCollections,
	GetUserOrganizations,
	GetUserProjects,
} from '@amberite/client-runtime/queries/modrinth'
import type { Collection, Project } from '@amberite/contracts/modrinth'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { AutoLink } from '@amberite/ui/components/base/AutoLink'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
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
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { NormalPage } from '@amberite/ui/components/page/NormalPage'
import { ProjectCard } from '@amberite/ui/components/project/card/ProjectCard'
import { ProjectCardList } from '@amberite/ui/components/project/ProjectCardList'
import { UserBadges } from '@amberite/ui/components/user/UserBadges'
import type { Icon } from '@amberite/ui/icons/Icon'
import { defineMessages, type MessageDescriptor, type VIntl } from '@amberite/ui/composables/i18n'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import { sortProjectTypes } from '@amberite/ui/utils/project-types'
import BadgeCheckIcon from '@modrinth/assets/icons/badge-check.svg?view'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import LibraryIcon from '@modrinth/assets/icons/library.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import ReportIcon from '@modrinth/assets/icons/report.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { ActOnFriend } from '../sharing/components/FriendsList.ts'

const SITE = 'https://modrinth.com'
const MODRINTH_USER_ID = '2REoufqX'
const OFFICIAL_ACCOUNT_IDS = [MODRINTH_USER_ID, 'GVFjtWTf']

const messages = defineMessages({
	notFound: { id: 'profile.error.not-found', defaultMessage: 'User not found' },
	loadFailed: {
		id: 'profile.error.load-description',
		defaultMessage: 'The user profile could not be loaded.',
	},
	manageProjects: { id: 'profile.button.manage-projects', defaultMessage: 'Manage projects' },
	block: { id: 'profile.button.block', defaultMessage: 'Block' },
	unblock: { id: 'profile.button.unblock', defaultMessage: 'Unblock' },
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
	noProjectsSelf: {
		id: 'profile.label.no-projects-auth-description',
		defaultMessage: "You don't have any projects yet.",
	},
	createProject: { id: 'profile.button.create-project', defaultMessage: 'Create a project' },
	noCollections: {
		id: 'profile.label.no-collections',
		defaultMessage: 'This user has no collections!',
	},
	noCollectionsSelf: {
		id: 'profile.label.no-collections-auth-description',
		defaultMessage: "You don't have any collections yet.",
	},
	createCollection: {
		id: 'profile.button.create-collection',
		defaultMessage: 'Create a collection',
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
	blockTitle: { id: 'profile.block-user.title', defaultMessage: 'Block {username}' },
	blockAdmonitionTitle: {
		id: 'profile.block-user.admonition-title',
		defaultMessage: 'Are you sure you want to block this user?',
	},
	blockAdmonitionBody: {
		id: 'profile.block-user.admonition-body',
		defaultMessage:
			'{username} will not be able to send you friend requests, invite you to shared instances or invite you to Modrinth Hosting servers.',
	},
	blockedTitle: { id: 'profile.block-user.success-title', defaultMessage: 'User blocked' },
	blockedText: {
		id: 'profile.block-user.success-description',
		defaultMessage: '{username} has been blocked.',
	},
	blockFailedTitle: {
		id: 'profile.block-user.error-title',
		defaultMessage: 'Failed to block user',
	},
	blockFailedText: {
		id: 'profile.block-user.error-description',
		defaultMessage: 'An error occurred while blocking this user. Please try again.',
	},
	unblockedTitle: { id: 'profile.unblock-user.success-title', defaultMessage: 'User unblocked' },
	unblockedText: {
		id: 'profile.unblock-user.success-description',
		defaultMessage: '{username} has been unblocked.',
	},
	unblockFailedTitle: {
		id: 'profile.unblock-user.error-title',
		defaultMessage: 'Failed to unblock user',
	},
	unblockFailedText: {
		id: 'profile.unblock-user.error-description',
		defaultMessage: 'An error occurred while unblocking this user. Please try again.',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	Retried: {},
	ToggledMenu: { open: Schema.Boolean },
	ClickedCopy: { text: Schema.String },
	ClickedEditProfile: {},
	ClickedBlock: { userId: Schema.String, username: Schema.String, blocked: Schema.Boolean },
	ClosedBlock: {},
	ConfirmedBlock: { userId: Schema.String, username: Schema.String },
	Acted: { title: Schema.String, text: Schema.String, type: Schema.Literals(['success', 'error']) },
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

/** Blocks or unblocks an account, then says how it went. */
const act = (intl: VIntl, userId: string, username: string, action: 'block' | 'unblock') => {
	const text = {
		block: [
			messages.blockedTitle,
			messages.blockedText,
			messages.blockFailedTitle,
			messages.blockFailedText,
		],
		unblock: [
			messages.unblockedTitle,
			messages.unblockedText,
			messages.unblockFailedTitle,
			messages.unblockFailedText,
		],
	}[action]
	return ActOnFriend.make({ action, userId }).pipe(
		Command.map((result) => {
			const failed = result._tag === 'FailedAction'
			return Message.Acted({
				type: failed ? 'error' : 'success',
				title: intl.formatMessage(text[failed ? 2 : 0]!),
				text: intl.formatMessage(text[failed ? 3 : 1]!, { username }),
			})
		}),
	)
}

const compare = (a: string, b: string) => a.localeCompare(b)

/** Published projects first by downloads, then the rest, as the old profile sorted them. */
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
const sortProjects = (projects: ReadonlyArray<Project>) =>
	projects.toSorted((first, second) => {
		const a = projectOrder[first.status] ?? 9
		const b = projectOrder[second.status] ?? 9
		if (a !== b) return a - b
		return a <= 4
			? second.downloads - first.downloads
			: DateTime.toEpochMillis(second.published) - DateTime.toEpochMillis(first.published)
	})

/** "mods" in the address becomes "mod"; "collections" stays itself. */
const typeOfParam = (param: string | undefined) => {
	if (param === undefined || param === '') return null
	if (param === 'collection' || param === 'collections') return 'collection'
	return param.endsWith('s') ? param.slice(0, -1) : param
}

/** Asks before blocking, and says what blocking does. */
const blockModal = (
	h: Html.H<typeof Message.Type>,
	intl: VIntl,
	open: boolean,
	user: { readonly id: string; readonly username: string },
) =>
	NewModal(h, {
		key: 'block',
		props: {
			open,
			header: intl.formatMessage(messages.blockTitle, { username: user.username }),
			fade: 'danger',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedBlock(), AfterHide: () => Message.Ignored() },
		slots: {
			body: h.div.children(
				Admonition(h, {
					type: 'critical',
					header: intl.formatMessage(messages.blockAdmonitionTitle),
					body: intl.formatMessage(messages.blockAdmonitionBody, { username: user.username }),
				}),
			),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.ClosedBlock())
					.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
				Button(h, { type: 'colored', color: 'red' })
					.on('click', Message.ConfirmedBlock({ userId: user.id, username: user.username }))
					.children(BanIcon(h), intl.formatMessage(messages.block)),
			),
		},
	})

/** A collection of the user's, as a card that opens it on the website. */
const collectionCard = (
	h: Html.H<typeof Message.Type>,
	intl: VIntl,
	collection: Collection,
	canSeeStatus: boolean,
) => {
	const statuses: Record<string, readonly [Icon, MessageDescriptor]> = {
		listed: [GlobeIcon, commonMessages.publicLabel],
		unlisted: [LinkIcon, commonMessages.unlistedLabel],
		private: [LockIcon, commonMessages.privateLabel],
		rejected: [XIcon, commonMessages.rejectedLabel],
	}
	const status = statuses[collection.status]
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
					'card-shadow smart-clickable:outline-on-focus smart-clickable:highlight-on-hover flex h-full w-full flex-col gap-4 overflow-hidden rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 text-left transition-all',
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
						canSeeStatus &&
							status !== undefined &&
							h.div
								.class('flex items-center gap-1')
								.children(status[0](h), intl.formatMessage(status[1])),
					),
				),
		],
	})
}

const UserEvents = UiSchema.TaggedEnum({
	/** The Profile tab of settings was asked for. */
	EditProfile: {},
})

/** A Modrinth user, `/user/:user`, and their projects, narrowed by `/user/:user/:projectType`. */
export const UserPage = Html.component({
	name: 'UserPage',
	props: Schema.Struct({ user: Schema.String, projectType: Schema.optional(Schema.String) }),
	model: Schema.Struct({ menuOpen: Schema.Boolean, blocking: Schema.Boolean }),
	message: Message,
	events: UserEvents,
	reads: { intl: I18n },
	queries: {
		user: { query: GetUser, args: ({ props }) => ({ id: props.user }) },
		projects: { query: GetUserProjects, args: ({ props }) => ({ id: props.user }) },
		organizations: { query: GetUserOrganizations, args: ({ props }) => ({ id: props.user }) },
		collections: { query: GetUserCollections, args: ({ props }) => ({ id: props.user }) },
		accounts: { query: WatchAccounts, args: () => ({}) },
		friends: { query: WatchFriends, args: () => ({}) },
	},
})
	.make({
		init: () => ({ menuOpen: false, blocking: false }),
		update: {
			ClickedRetry: ($) => $.run(RetryUser.make({ id: $.props.user })),
			Retried: ($) => $.model,
			Ignored: ($) => $.model,
			ToggledMenu: ($, { open }) => $.evolve({ menuOpen: open }),
			ClickedCopy: ($, { text }) => $.evolve({ menuOpen: false }).run(CopyText.make({ text })),
			ClickedBlock: ($, { userId, username, blocked }) =>
				blocked
					? $.evolve({ menuOpen: false }).run(act($.reads.intl, userId, username, 'unblock'))
					: $.evolve({ menuOpen: false, blocking: true }),
			ClickedEditProfile: ($) => $.emit(UserEvents.EditProfile()),
			ClosedBlock: ($) => $.evolve({ blocking: false }),
			ConfirmedBlock: ($, { userId, username }) =>
				$.evolve({ blocking: false }).run(act($.reads.intl, userId, username, 'block')),
			Acted: ($, { title, text, type }) =>
				$.send(Notifications, NotificationChange.Added({ notification: { title, text, type } })),
		},
		head: ({ props }) => [Head.title(props.user)],
		view: (h, model) => {
			const intl = h.reads.intl
			const retry = () =>
				PageLayout(h, {
					main: h.div.class('w-full p-2').children(
						h.div.class('flex min-h-[24rem] items-center justify-center p-6').children(
							EmptyState(h, {
								type: 'error',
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
			return AsyncResult.match(h.queries.user, {
				onInitial: () => PageLayout(h, { main: h.div, loading: true }),
				onFailure: retry,
				onSuccess: ({ value: user }) => {
					const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
					const organizations = AsyncResult.isSuccess(h.queries.organizations)
						? h.queries.organizations.value
						: []
					const collections = AsyncResult.isSuccess(h.queries.collections)
						? h.queries.collections.value
						: []
					const viewer = AsyncResult.isSuccess(h.queries.accounts)
						? h.queries.accounts.value.signedIn?.userId
						: undefined
					const blockedIds = AsyncResult.isSuccess(h.queries.friends)
						? h.queries.friends.value.blocked.map((person) => person.userId)
						: []
					const isSelf = viewer === user.id
					const isBlocked = blockedIds.includes(user.id)
					const isModrinthUser = user.id === MODRINTH_USER_ID
					const isOfficial = OFFICIAL_ACCOUNT_IDS.includes(user.id)
					const selected = typeOfParam(h.props.projectType)
					const downloads = projects.reduce((sum, project) => sum + project.downloads, 0)
					const types =
						sortProjects(projects).length === 0
							? []
							: [...new Set(projects.map((project) => project.projectType))]
					const tabTypes = sortProjectTypes([
						...types,
						...(collections.length > 0 ? ['collection'] : []),
					])
					const filtered = sortProjects(projects).filter(
						(project) => selected === null || project.projectType === selected,
					)
					const earliest: Partial<Record<string, number>> = {}
					for (const project of projects) {
						const published = DateTime.toEpochMillis(project.published)
						const before = earliest[project.projectType]
						if (before === undefined || published < before)
							earliest[project.projectType] = published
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
					const full = (value: number) => new Intl.NumberFormat(intl.locale).format(value)
					const others = user.id !== viewer
					const sidebarSection =
						'border-0 border-b-[1px] border-solid border-[--brand-gradient-border] p-4'
					const showProjectsEmpty =
						selected !== 'collection' &&
						filtered.length === 0 &&
						(selected !== null || collections.length === 0)
					const sortedCollections = collections.toSorted(
						(first, second) =>
							DateTime.toEpochMillis(second.updated) - DateTime.toEpochMillis(first.updated) ||
							DateTime.toEpochMillis(second.created) - DateTime.toEpochMillis(first.created),
					)
					return PageLayout(h, {
						main: h.div.class('w-full p-2').children(
							blockModal(h, intl, model.blocking, user),
							NormalPage(h, {
								sidebar: 'right',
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
															children: [
																counted(
																	compact(projects.length),
																	intl.formatMessage(messages.projectCount, {
																		count: projects.length,
																	}),
																),
															],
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
												isSelf &&
													Button(h, { size: 'xl' })
														.on('click', Message.ClickedEditProfile())
														.children(EditIcon(h), intl.formatMessage(commonMessages.editButton)),
												ActionMenu(h, {
													key: 'more',
													label: intl.formatMessage(commonMessages.moreOptionsButton),
													open: model.menuOpen,
													onOpenChange: (open) => Message.ToggledMenu({ open }),
													options: [
														...(isSelf
															? [
																	{
																		id: 'manage-projects',
																		label: intl.formatMessage(messages.manageProjects),
																		icon: BoxIcon,
																		href: `${SITE}/dashboard/projects`,
																	},
																]
															: []),
														...(others
															? [
																	{
																		id: 'report',
																		label: intl.formatMessage(commonMessages.reportButton),
																		icon: ReportIcon,
																		danger: true,
																		href: `${SITE}/report?item=user&itemID=${encodeURIComponent(user.id)}`,
																	},
																	{
																		id: 'block',
																		label: intl.formatMessage(
																			isBlocked ? messages.unblock : messages.block,
																		),
																		icon: BanIcon,
																		danger: true,
																		onPick: Message.ClickedBlock({
																			userId: user.id,
																			username: user.username,
																			blocked: isBlocked,
																		}),
																	},
																]
															: []),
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
														button(
															IconButton(h, {
																label: intl.formatMessage(commonMessages.moreOptionsButton),
																type: 'quiet',
																size: 'xl',
															}),
														).children(MoreVerticalIcon(h)),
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
												route: AppRoute.UserProjects.href({
													params: { user: h.props.user, projectType: h.props.projectType ?? '' },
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
													ProjectCard(h, {
														key: project.id,
														intl,
														link: AppRoute.Description.href({
															params: { id: project.id },
															search: {},
														}),
														iconUrl: project.iconUrl ?? null,
														tintBy: project.id,
														title: project.title,
														summary: project.description,
														tags: project.categories,
														allTags: [...project.categories, ...project.additionalCategories],
														downloads: project.downloads,
														followers: project.followers,
														date: DateTime.toEpochMillis(project.updated),
														dateType: 'updated',
														environment: ['mod', 'modpack'].includes(project.projectType)
															? environmentOf(project.clientSide, project.serverSide)
															: undefined,
													}),
												),
											),
										showProjectsEmpty &&
											EmptyState(h, {
												type: 'empty',
												heading: intl.formatMessage(messages.noProjects),
												description: isSelf
													? intl.formatMessage(messages.noProjectsSelf)
													: undefined,
												actions: isSelf
													? [
															ButtonLink(h, {
																href: `${SITE}/dashboard/projects`,
																type: 'colored',
																color: 'brand',
															}).children(intl.formatMessage(messages.createProject)),
														]
													: undefined,
											}),
										(selected === null || selected === 'collection') &&
											ProjectCardList(h, { layout: 'grid' }).children(
												sortedCollections.map((collection) =>
													collectionCard(h, intl, collection, isSelf),
												),
											),
										selected === 'collection' &&
											collections.length === 0 &&
											EmptyState(h, {
												type: 'empty',
												heading: intl.formatMessage(messages.noCollections),
												description: isSelf
													? intl.formatMessage(messages.noCollectionsSelf)
													: undefined,
												actions: isSelf
													? [
															ButtonLink(h, {
																href: `${SITE}/dashboard/collections`,
																type: 'colored',
																color: 'brand',
															}).children(intl.formatMessage(messages.createCollection)),
														]
													: undefined,
											}),
									),
								],
								sidebarContent: [
									h.div.class('flex flex-col').children(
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
											),
										UserBadges(h, {
											intl,
											class: sidebarSection,
											facts: {
												role: user.role,
												badges: user.badges ?? 0,
												hasMidas: ((user.badges ?? 0) & 1) !== 0,
												downloads,
												joinedAt: DateTime.toEpochMillis(user.created),
												earliestProjectByType: earliest,
											},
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
				WatchAccounts.layer,
				WatchFriends.layer,
				RetryUser.layer,
				ActOnFriend.layer,
			),
		),
	)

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
