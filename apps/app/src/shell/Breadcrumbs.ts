import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { GetProject, GetUser, GetVersion } from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { CoreServers } from '@amberite/client-runtime/servers'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages, formatProjectTypeSentence } from '@amberite/ui/utils/common-messages'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import ShirtIcon from '@modrinth/assets/icons/shirt.svg?view'
import VersionIcon from '@modrinth/assets/icons/version.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { AppRoute } from '../routes.ts'
import { ServerIcon } from '../servers/components/ServerIcon.ts'
import { instanceOfServer } from '../sharing/linked-servers.ts'

const messages = defineMessages({
	home: { id: 'app.navigation.home', defaultMessage: 'Home' },
	skins: { id: 'app.breadcrumbs.skins', defaultMessage: 'Skin selector' },
	screenshots: { id: 'app.screenshots.heading', defaultMessage: 'Screenshots' },
	discover: { id: 'app.browse.discover-project-type', defaultMessage: 'Discover {projectType}' },
	discoverServers: { id: 'app.browse.discover-servers', defaultMessage: 'Discover servers' },
})

type Page = typeof AppRoute.Type

/** One step of the trail: its page and its picture. */
type Crumb = {
	readonly key: string
	readonly label: string
	readonly href: string
	readonly visual:
		| { readonly icon: Icon }
		| { readonly image: string | null; readonly tintBy: string; readonly circle: boolean }
		| {
				readonly instance: {
					readonly instanceId: string
					readonly name: string
					readonly iconPath: string | null
				}
		  }
		| { readonly server: Parameters<typeof ServerIcon>[1]['props'] }
}

/** The id of the instance of this computer a route is in, or installs to with `?i=`. */
const instanceOf = (route: Page): string | undefined => {
	switch (route._tag) {
		case 'InstanceOverview':
		case 'InstanceContent':
		case 'InstanceWorlds':
		case 'InstanceShare':
		case 'InstanceHistory':
		case 'InstanceContentFilter':
		case 'InstanceFiles':
		case 'InstanceScreenshots':
		case 'InstanceLogs':
			return route.params.id
		case 'Browse':
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery': {
			const { i, core } = route.search
			return core === undefined ? i : undefined
		}
		default:
			return undefined
	}
}

/** The server a route manages, or installs to with `?i=` and its `core`. */
const serverOf = (route: Page): string | undefined => {
	switch (route._tag) {
		case 'ServerManageOverview':
		case 'ServerManagePlay':
		case 'ServerManageContent':
		case 'ServerManageContentFilter':
		case 'ServerManageFiles':
		case 'ServerManageBackups':
		case 'ServerManageAccess':
		case 'ServerManageHistory':
			return route.params.id
		case 'Browse':
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery':
			return route.search.core === undefined ? undefined : route.search.i
		default:
			return undefined
	}
}

/** The place a page takes in the trail. A root page starts the trail over; the others go under it. */
const placeOf = (route: Page) => {
	switch (route._tag) {
		case 'Description':
		case 'Versions':
		case 'Gallery':
			return 'project'
		case 'Version':
			return 'version'
		case 'User':
		case 'UserProjects':
			return 'user'
		default:
			return 'root'
	}
}

/** The page of the instance or server a project installs to. */
const targetOf = (route: Page): Page | undefined => {
	const instanceId = instanceOf(route)
	const serverId = serverOf(route)
	return instanceId !== undefined
		? { _tag: 'InstanceContent', params: { id: instanceId }, search: {} }
		: serverId !== undefined
			? { _tag: 'ServerManageOverview', params: { id: serverId }, search: {} }
			: undefined
}

const targetId = (route: Page | undefined) => route && (instanceOf(route) ?? serverOf(route))

/**
 * The pages of the trail once `route` shows: it takes its place, and what was under the page that
 * had it goes. A project that installs somewhere else than the trail says starts it over from there.
 */
export const follow = (trail: ReadonlyArray<Page>, route: Page): ReadonlyArray<Page> => {
	const place = placeOf(route)
	if (place === 'root') return [route]
	if (route._tag === 'Version') {
		const { params, search } = route
		return [...follow(trail, { _tag: 'Versions', params: { id: params.id }, search }), route]
	}
	const target = targetOf(route)
	const above = target === undefined || targetId(trail[0]) === targetId(target) ? trail : [target]
	const at = above.findIndex((page) => placeOf(page) === place)
	return [...(at === -1 ? above : above.slice(0, at)), route]
}

/**
 * Whether the trail is too long for its element, after each change of either's size. While it is,
 * the pointer entering scrolls it past once, in ten seconds.
 */
export const ScrollTrail = Mount.makeStream('ScrollTrail', {}, (outer: HTMLElement) =>
	Stream.callback<boolean>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const trail = outer.firstElementChild ?? outer
				const overflow = () => {
					const { paddingLeft, paddingRight } = getComputedStyle(outer)
					const room =
						outer.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight)
					return trail.scrollWidth - room
				}
				let scrolling: Animation | undefined
				const scroll = () => {
					const hidden = overflow()
					if (hidden <= 0 || scrolling?.playState === 'running') return
					const at = (offset: number, x: number) => ({
						offset,
						transform: `translateX(${-x}px)`,
						easing: 'ease-in-out',
					})
					scrolling = trail.animate(
						[at(0, 0), at(0.35, hidden), at(0.65, hidden), at(1, 0)],
						10_000,
					)
				}
				const observer = new ResizeObserver(() => Queue.offerUnsafe(queue, overflow() > 0))
				observer.observe(outer)
				observer.observe(trail)
				outer.addEventListener('mouseenter', scroll)
				return () => {
					observer.disconnect()
					outer.removeEventListener('mouseenter', scroll)
				}
			}),
			(stop) => Effect.sync(stop),
		),
	).pipe(Stream.changes),
)

const Message = UiSchema.TaggedEnum({
	Followed: {},
	Measured: { overflows: Schema.Boolean },
})

/**
 * Where the shown page sits, in the title bar: a section, then the pages opened from it, such as a
 * project and one of its versions. A trail too long for its room scrolls past once when hovered.
 */
export const BreadcrumbsNoDeps = Html.component({
	name: 'Breadcrumbs',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({
		trail: Schema.Array(AppRoute),
		overflows: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		instances: {
			query: LocalInstances,
			args: ({ props, model }) =>
				follow(model.trail, props.route).some((page) => targetId(page) !== undefined)
					? {}
					: undefined,
		},
		cores: {
			query: AccountCores,
			args: ({ props, model }) =>
				follow(model.trail, props.route).some((page) => serverOf(page) !== undefined)
					? {}
					: undefined,
		},
		servers: {
			queryMany: CoreServers,
			args: ({ queries: { cores } }) =>
				AsyncResult.isSuccess(cores) ? (cores.value ?? []).map(({ id }) => ({ coreId: id })) : [],
		},
		project: {
			queryMany: GetProject,
			args: ({ props, model }) =>
				follow(model.trail, props.route).flatMap((page) =>
					placeOf(page) === 'project' && 'id' in page.params ? [{ id: page.params.id }] : [],
				),
		},
		version: {
			queryMany: GetVersion,
			args: ({ props }) =>
				props.route._tag === 'Version' ? [{ id: props.route.params.version }] : [],
		},
		user: {
			queryMany: GetUser,
			args: ({ props, model }) =>
				follow(model.trail, props.route).flatMap((page) =>
					'user' in page.params ? [{ id: page.params.user }] : [],
				),
		},
	},
}).make({
	init: ($) => ({ trail: follow([], $.props.route), overflows: false }),
	update: {
		Followed: ($) => $.evolve({ trail: follow($.model.trail, $.props.route) }),
		Measured: ($, { overflows }) => $.evolve({ overflows }),
	},
	subscriptions: ({ props }) => [
		Subscription.make('route', AppRoute.print(props.route), () => Stream.make(Message.Followed())),
	],
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const loading = t(commonMessages.loadingLabel)
		const loaded = <A>(result: AsyncResult.AsyncResult<A, unknown> | undefined) =>
			result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined

		const instanceCrumbs = (page: Page): ReadonlyArray<Crumb> => {
			const instanceId = instanceOf(page)
			if (instanceId === undefined) return []
			const instance = loaded(h.queries.instances)?.find(({ id }) => id === instanceId)
			const params = { id: instanceId }
			return [
				{
					key: `instance:${instanceId}`,
					label: instance?.name ?? loading,
					href:
						page._tag === 'Browse' && page.params.projectType === 'server'
							? AppRoute.InstanceWorlds.href({ params })
							: AppRoute.InstanceContent.href({ params }),
					visual: {
						instance: {
							instanceId,
							name: '',
							iconPath: instance?.iconPath ?? null,
						},
					},
				},
			]
		}
		const serverCrumbs = (page: Page): ReadonlyArray<Crumb> => {
			const serverId = serverOf(page)
			if (serverId === undefined) return []
			const cores = loaded(h.queries.cores) ?? []
			return h.queries.servers.flatMap(({ args, result }) =>
				(loaded(result) ?? [])
					.filter((server) => server.serverId === serverId)
					.flatMap((server): ReadonlyArray<Crumb> => {
						const { serverId: id, name, icon } = server
						const instance = instanceOfServer(server, loaded(h.queries.instances) ?? [])
						return [
							...(instance === undefined
								? []
								: [
										{
											key: `instance:${instance.id}`,
											label: instance.name,
											href: AppRoute.InstanceOverview.href({ params: { id: instance.id } }),
											visual: {
												instance: {
													instanceId: instance.id,
													name: '',
													iconPath: instance.iconPath,
												},
											},
										},
									]),
							{
								key: `server:${id}`,
								label: name,
								href: AppRoute.ServerManageOverview.href({ params: { id } }),
								visual: {
									server: {
										coreId: args.coreId,
										coreName: cores.find((core) => core.id === args.coreId)?.name ?? '',
										serverId: id,
										icon,
										size: '20px' as const,
									},
								},
							},
						]
					}),
			)
		}
		const root = (key: string, label: string, href: string, icon: Icon): Crumb => ({
			key,
			label,
			href,
			visual: { icon },
		})
		const discover = (projectType: string) =>
			projectType === 'server'
				? t(messages.discoverServers)
				: t(messages.discover, { projectType: formatProjectTypeSentence(t, projectType, 2) })

		const crumbsOf = (page: Page): ReadonlyArray<Crumb> => {
			switch (page._tag) {
				case 'Home':
					return [root('home', t(messages.home), AppRoute.Home.href({}), PlayIcon)]
				case 'ServerManageOverview':
				case 'ServerManagePlay':
				case 'ServerManageContent':
				case 'ServerManageContentFilter':
				case 'ServerManageFiles':
				case 'ServerManageBackups':
				case 'ServerManageAccess':
				case 'ServerManageHistory':
					return serverCrumbs(page)
				case 'Browse': {
					const { projectType } = page.params
					return [
						...instanceCrumbs(page),
						...serverCrumbs(page),
						root(`browse:${projectType}`, discover(projectType), AppRoute.print(page), CompassIcon),
					]
				}
				case 'Skins':
					return [root('skins', t(messages.skins), AppRoute.Skins.href({}), ShirtIcon)]
				case 'Screenshots':
					return [
						root('screenshots', t(messages.screenshots), AppRoute.Screenshots.href({}), ImageIcon),
					]
				case 'User':
				case 'UserProjects': {
					const user = loaded(h.queries.user[0]?.result)
					return [
						{
							key: `user:${page.params.user}`,
							label: user?.username ?? page.params.user,
							href: AppRoute.print(page),
							visual: { image: user?.avatarUrl ?? null, tintBy: page.params.user, circle: true },
						},
					]
				}
				case 'Description':
				case 'Versions':
				case 'Gallery': {
					const project = loaded(h.queries.project[0]?.result)
					return [
						{
							key: `project:${page.params.id}`,
							label: project?.title ?? loading,
							href: AppRoute.print(page),
							visual: { image: project?.iconUrl ?? null, tintBy: page.params.id, circle: false },
						},
					]
				}
				case 'Version': {
					const version = loaded(h.queries.version[0]?.result)
					return [
						root(
							`version:${page.params.version}`,
							version === undefined
								? t(commonMessages.versionLabel)
								: `${t(commonMessages.versionLabel)} ${version.versionNumber}`,
							AppRoute.print(page),
							VersionIcon,
						),
					]
				}
				case 'InstanceOverview':
				case 'InstanceContent':
				case 'InstanceWorlds':
				case 'InstanceShare':
				case 'InstanceHistory':
				case 'InstanceContentFilter':
				case 'InstanceFiles':
				case 'InstanceScreenshots':
				case 'InstanceLogs':
					return instanceCrumbs(page)
				case 'NotFound':
					return []
			}
		}
		const trail = follow(model.trail, h.props.route).flatMap(crumbsOf)

		return h.nav
			.class(
				'min-w-0 overflow-hidden pl-4',
				model.overflows &&
					'[mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%_-_12px),transparent)]',
			)
			.attr('aria-label', 'Breadcrumbs')
			.attr('data-tauri-drag-region', '')
			.onMount(ScrollTrail({}).pipe(Mount.map((overflows) => Message.Measured({ overflows }))))
			.children(
				h.div
					.class('flex w-fit items-center gap-2 pr-4')
					.attr('data-tauri-drag-region', '')
					.children(
						trail.flatMap((crumb, index) => {
							const last = index === trail.length - 1
							const visual =
								'icon' in crumb.visual
									? crumb.visual
											.icon(h)
											.class('size-5 shrink-0 text-primary')
											.attr('aria-hidden', 'true')
									: 'instance' in crumb.visual
										? InstanceIcon(h, {
												key: `icon:${crumb.key}`,
												props: {
													...crumb.visual.instance,
													size: '20px',
													noShadow: true,
													class: '!rounded-md',
												},
											})
										: 'server' in crumb.visual
											? ServerIcon(h, { key: `icon:${crumb.key}`, props: crumb.visual.server })
											: Avatar(h, {
													key: `avatar:${crumb.key}`,
													props: {
														src: crumb.visual.image,
														size: '20px',
														noShadow: true,
														raised: true,
														tintBy: crumb.visual.tintBy,
														circle: crumb.visual.circle,
														...(crumb.visual.circle ? {} : { class: '!rounded-md' }),
													},
												})
							const look =
								'flex shrink-0 items-center gap-1.5 whitespace-nowrap text-base font-medium leading-6'
							const body = [visual, h.span.children(crumb.label)]
							const item = last
								? h.span
										.key(crumb.key)
										.class(look, 'cursor-default select-none text-contrast')
										.attrs({ 'aria-current': 'page', 'data-tauri-drag-region': '' })
										.children(...body)
								: h.a
										.key(crumb.key)
										.attr('href', crumb.href)
										.class(look, 'text-primary hover:text-contrast')
										.children(...body)
							return last
								? [item]
								: [
										item,
										ChevronRightIcon(h)
											.key(`after:${crumb.key}`)
											.class('size-5 shrink-0 text-primary')
											.attr('data-tauri-drag-region', ''),
									]
						}),
					),
			)
	},
})

export const Breadcrumbs = BreadcrumbsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LocalInstances.layer,
			AccountCores.layer,
			CoreServers.layer,
			GetProject.layer,
			GetVersion.layer,
			GetUser.layer,
		),
	),
)
