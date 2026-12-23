import { commonMessages } from '@amberite/ui/utils/common-messages'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import ShirtIcon from '@modrinth/assets/icons/shirt.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { QuickInstances } from '../playing/components/QuickInstances.ts'
import { AppRoute } from '../routes.ts'
import { NavButton } from './nav-button.ts'

const messages = defineMessages({
	home: { id: 'app.nav.home', defaultMessage: 'Home' },
	modrinthHosting: { id: 'app.nav.modrinth-hosting', defaultMessage: 'Servers' },
	createNewInstance: { id: 'app.nav.create-new-instance', defaultMessage: 'Create new instance' },
	skinSelector: { id: 'app.skins.title', defaultMessage: 'Skin selector' },
	screenshots: { id: 'app.nav.screenshots', defaultMessage: 'Screenshots' },
})

type Route = typeof AppRoute.Type

const PROJECT_PAGES: ReadonlySet<Route['_tag']> = new Set([
	'Description',
	'Versions',
	'Version',
	'Gallery',
])
const SERVER_PAGES: ReadonlySet<Route['_tag']> = new Set([
	'ServerManageOverview',
	'ServerManagePlay',
	'ServerManageContent',
	'ServerManageContentFilter',
	'ServerManageFiles',
	'ServerManageBackups',
	'ServerManageAccess',
	'ServerManageHistory',
])

/**
 * What Browse or a project page installs to, which the rail lights as the page above it: the
 * instance's own button, or Servers for a server. Null for plain browsing and other pages.
 */
const browsingFor = (route: Route) => {
	switch (route._tag) {
		case 'Browse':
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery':
			return route.search.i === undefined
				? null
				: route.search.core === undefined
					? 'instance'
					: 'server'
		default:
			return null
	}
}

/** The rail on the window's left: the App's sections, a new instance, settings and the account. */
export const NavRail = <M, R>(
	h: Html.H<M>,
	{
		route,
		intl,
		onCreateInstance,
		onOpenSettings,
		account,
	}: {
		readonly route: Route
		readonly intl: VIntl
		readonly onCreateInstance: M
		readonly onOpenSettings: M
		readonly account: View.Child<M, R>
	},
) => {
	const target = browsingFor(route)
	return h.nav
		.class(
			'app-grid-navbar flex w-(--left-bar-width) flex-col gap-1 bg-bg-chrome p-2 pt-0 [&>*]:shrink-0',
		)
		.children(
			NavButton(
				h,
				{
					label: intl.formatMessage(messages.home),
					href: AppRoute.Home.href(),
					primary: route._tag === 'Home',
				},
				PlayIcon(h).class('ml-0.5'),
			),
			NavButton(
				h,
				{
					label: intl.formatMessage(commonMessages.discoverContentLabel),
					href: AppRoute.Browse.href({ params: { projectType: 'modpack' } }),
					primary: route._tag === 'Browse' && target === null,
					subpage: PROJECT_PAGES.has(route._tag) && target === null,
				},
				CompassIcon(h),
			),
			NavButton(
				h,
				{
					label: intl.formatMessage(messages.skinSelector),
					href: AppRoute.Skins.href(),
					primary: route._tag === 'Skins',
				},
				ShirtIcon(h),
			),
			// PORT: shown only while the synced `screenshots` option is on.
			NavButton(
				h,
				{
					label: intl.formatMessage(messages.screenshots),
					href: AppRoute.Screenshots.href(),
					primary: route._tag === 'Screenshots',
				},
				ImageIcon(h),
			),
			NavButton(
				h,
				{
					label: intl.formatMessage(messages.modrinthHosting),
					href: AppRoute.Servers.href(),
					primary: route._tag === 'Servers',
					subpage: SERVER_PAGES.has(route._tag) || target === 'server',
				},
				ServerStackIcon(h),
			),
			h.div.class('flex min-h-0 flex-1 flex-col gap-1').children(
				QuickInstances(h, {
					key: 'quick-instances',
					props: {
						activeInstanceId: 'id' in route.params ? route.params.id : null,
						browsedInstanceId:
							target === 'instance' && 'i' in route.search ? (route.search.i ?? null) : null,
					},
				}),
				h.div.class('flex shrink-0 flex-col items-center').children(
					NavButton(
						h,
						{
							label: intl.formatMessage(messages.createNewInstance),
							onClick: onCreateInstance,
						},
						PlusIcon(h),
					),
				),
			),
			NavButton(
				h,
				{ label: intl.formatMessage(commonMessages.settingsLabel), onClick: onOpenSettings },
				SettingsIcon(h),
			),
			account,
		)
}
