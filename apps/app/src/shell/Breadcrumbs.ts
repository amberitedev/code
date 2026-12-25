import type { Where } from '@amberite/client-runtime/instances'
import { InstanceInfo } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { GetProject, GetVersion } from '@amberite/client-runtime/queries/modrinth'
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
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import ShirtIcon from '@modrinth/assets/icons/shirt.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import VersionIcon from '@modrinth/assets/icons/version.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { AppRoute } from '../routes.ts'
import { ServerIcon } from '../servers/components/ServerIcon.ts'

const messages = defineMessages({
	home: { id: 'app.navigation.home', defaultMessage: 'Home' },
	servers: { id: 'app.breadcrumbs.servers', defaultMessage: 'Servers' },
	skins: { id: 'app.breadcrumbs.skins', defaultMessage: 'Skin selector' },
	screenshots: { id: 'app.screenshots.heading', defaultMessage: 'Screenshots' },
	discover: { id: 'app.browse.discover-project-type', defaultMessage: 'Discover {projectType}' },
	discoverServers: { id: 'app.browse.discover-servers', defaultMessage: 'Discover servers' },
})

/** One step of the trail: its page, unless it is the page shown, and its picture. */
type Crumb = {
	readonly key: string
	readonly label: string
	readonly href: string | null
	readonly visual:
		| { readonly icon: Icon }
		| { readonly image: string | null }
		| {
				readonly instance: {
					readonly instanceId: string
					readonly name: string
					readonly iconPath: string | null
				}
		  }
		| { readonly server: Parameters<typeof ServerIcon>[1]['props'] }
}

/** The instance of this computer a route is in, or installs to with `?i=`. */
const instanceOf = (
	route: typeof AppRoute.Type,
): { where: Where; instanceId: string } | undefined => {
	switch (route._tag) {
		case 'InstanceContent':
		case 'InstanceWorlds':
		case 'InstanceShare':
		case 'InstanceHistory':
		case 'InstanceContentFilter':
		case 'InstanceFiles':
		case 'InstanceScreenshots':
		case 'InstanceLogs':
			return { where: { _tag: 'Local' }, instanceId: route.params.id }
		case 'Browse':
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery': {
			const { i, core } = route.search
			return i === undefined || core !== undefined
				? undefined
				: { where: { _tag: 'Local' }, instanceId: i }
		}
		default:
			return undefined
	}
}

/** The server a route manages, or installs to with `?i=` and its `core`. */
const serverOf = (route: typeof AppRoute.Type): string | undefined => {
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

const projectOf = (route: typeof AppRoute.Type) =>
	route._tag === 'Description' ||
	route._tag === 'Versions' ||
	route._tag === 'Version' ||
	route._tag === 'Gallery'
		? route
		: undefined

/**
 * Where the shown page sits, in the title bar: a section, then what in it, such as an instance and
 * a project going into it. The route says all of it, so going back keeps the trail.
 */
export const BreadcrumbsNoDeps = Html.component({
	name: 'Breadcrumbs',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Null,
	message: Schema.Never,
	reads: { intl: I18n },
	queries: {
		instance: {
			queryMany: InstanceInfo,
			args: ({ props }) => {
				const instance = instanceOf(props.route)
				return instance === undefined ? [] : [instance]
			},
		},
		cores: {
			query: AccountCores,
			args: ({ props }) => (serverOf(props.route) === undefined ? undefined : {}),
		},
		servers: {
			queryMany: CoreServers,
			args: ({ queries: { cores } }) =>
				AsyncResult.isSuccess(cores) ? (cores.value ?? []).map(({ id }) => ({ coreId: id })) : [],
		},
		project: {
			queryMany: GetProject,
			args: ({ props }) => {
				const project = projectOf(props.route)
				return project === undefined ? [] : [{ id: project.params.id }]
			},
		},
		version: {
			queryMany: GetVersion,
			args: ({ props }) =>
				props.route._tag === 'Version' ? [{ id: props.route.params.version }] : [],
		},
	},
}).make({
	init: () => null,
	update: {},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const { route } = h.props
		const loading = t(commonMessages.loadingLabel)
		const loaded = <A>(result: AsyncResult.AsyncResult<A, unknown> | undefined) =>
			result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined

		const inInstance = instanceOf(route)
		const instance = loaded(h.queries.instance[0]?.result)
		const instanceCrumbs: ReadonlyArray<Crumb> =
			inInstance === undefined
				? []
				: [
						{
							key: `instance:${inInstance.instanceId}`,
							label: instance?.name ?? loading,
							href: AppRoute.InstanceContent.href({ params: { id: inInstance.instanceId } }),
							visual: {
								instance: {
									instanceId: inInstance.instanceId,
									name: '',
									iconPath: instance?.iconPath ?? null,
								},
							},
						},
					]
		const serverId = serverOf(route)
		const cores = loaded(h.queries.cores) ?? []
		const serverCrumbs: ReadonlyArray<Crumb> = h.queries.servers.flatMap(({ args, result }) =>
			(loaded(result) ?? [])
				.filter((server) => server.serverId === serverId)
				.map(({ serverId: id, name, icon }) => ({
					key: `server:${id}`,
					label: name,
					href: AppRoute.ServerManageOverview.href({ params: { id } }),
					visual: {
						server: {
							coreId: args.coreId,
							coreName: cores.find((core) => core.id === args.coreId)?.name ?? '',
							serverId: id,
							icon,
							size: '20px',
						},
					},
				})),
		)
		const inProject = projectOf(route)
		const project = loaded(h.queries.project[0]?.result)
		const projectCrumbs: ReadonlyArray<Crumb> =
			inProject === undefined
				? []
				: [
						{
							key: `project:${inProject.params.id}`,
							label: project?.title ?? loading,
							href: AppRoute.Description.href({
								params: { id: inProject.params.id },
								search: inProject.search,
							}),
							visual: { image: project?.iconUrl ?? null },
						},
					]
		const version = loaded(h.queries.version[0]?.result)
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
		// The old trail kept the instance's Browse page, where its projects are found, under them.
		const browseCrumbs: ReadonlyArray<Crumb> =
			inProject?.search.i === undefined || project === undefined
				? []
				: [
						root(
							`browse:${project.projectType}`,
							discover(project.projectType),
							AppRoute.Browse.href({
								params: { projectType: project.projectType },
								search: inProject.search,
							}),
							CompassIcon,
						),
					]

		const inside: ReadonlyArray<Crumb> =
			serverId === undefined
				? instanceCrumbs
				: [
						root('servers', t(messages.servers), AppRoute.Servers.href({}), ServerStackIcon),
						...serverCrumbs,
					]

		const trail: ReadonlyArray<Crumb> = (() => {
			switch (route._tag) {
				case 'Home':
					return [root('home', t(messages.home), AppRoute.Home.href({}), PlayIcon)]
				case 'Servers':
					return [root('servers', t(messages.servers), AppRoute.Servers.href({}), ServerStackIcon)]
				case 'ServerManageOverview':
				case 'ServerManagePlay':
				case 'ServerManageContent':
				case 'ServerManageContentFilter':
				case 'ServerManageFiles':
				case 'ServerManageBackups':
				case 'ServerManageAccess':
				case 'ServerManageHistory':
					return inside
				case 'Browse': {
					const { projectType } = route.params
					return [
						...inside,
						root(
							`browse:${projectType}`,
							discover(projectType),
							AppRoute.print(route),
							CompassIcon,
						),
					]
				}
				case 'Skins':
					return [root('skins', t(messages.skins), AppRoute.Skins.href({}), ShirtIcon)]
				case 'Screenshots':
					return [
						root('screenshots', t(messages.screenshots), AppRoute.Screenshots.href({}), ImageIcon),
					]
				case 'User':
				case 'UserProjects':
					return [
						root(
							`user:${route.params.user}`,
							route.params.user,
							AppRoute.User.href({ params: { user: route.params.user } }),
							UserIcon,
						),
					]
				case 'Description':
				case 'Versions':
				case 'Gallery':
					return [...inside, ...browseCrumbs, ...projectCrumbs]
				case 'Version':
					return [
						...inside,
						...browseCrumbs,
						...projectCrumbs,
						root(
							`version:${route.params.version}`,
							version === undefined
								? t(commonMessages.versionLabel)
								: `${t(commonMessages.versionLabel)} ${version.versionNumber}`,
							AppRoute.print(route),
							VersionIcon,
						),
					]
				case 'InstanceContent':
				case 'InstanceWorlds':
				case 'InstanceShare':
				case 'InstanceHistory':
				case 'InstanceContentFilter':
				case 'InstanceFiles':
				case 'InstanceScreenshots':
				case 'InstanceLogs':
					return inside
				case 'ShareInvite':
				case 'NotFound':
					return []
			}
		})()

		return h.nav
			.class('flex min-w-0 items-center gap-2 overflow-hidden pl-4 pr-4')
			.attr('aria-label', 'Breadcrumbs')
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
										props: { ...crumb.visual.instance, size: '20px', noShadow: true },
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
												tintBy: crumb.key,
											},
										})
					const body = [visual, h.span.class('truncate').children(crumb.label)]
					const item =
						last || crumb.href === null
							? h.span
									.key(crumb.key)
									.class(
										'flex min-w-0 items-center gap-1.5 whitespace-nowrap text-base font-medium leading-6',
										last ? 'cursor-default select-none text-contrast' : 'text-primary',
									)
									.attrs(last ? { 'aria-current': 'page', 'data-tauri-drag-region': '' } : {})
									.children(...body)
							: h.a
									.key(crumb.key)
									.attr('href', crumb.href)
									.class(
										'flex shrink-0 items-center gap-1.5 whitespace-nowrap text-base font-medium leading-6 text-primary hover:text-contrast',
									)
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
			)
	},
})

export const Breadcrumbs = BreadcrumbsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceInfo.layer,
			AccountCores.layer,
			CoreServers.layer,
			GetProject.layer,
			GetVersion.layer,
		),
	),
)
