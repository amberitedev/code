import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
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

const messages = defineMessages({
	home: { id: 'app.nav.home', defaultMessage: 'Home' },
	modrinthHosting: { id: 'app.nav.modrinth-hosting', defaultMessage: 'Servers' },
	createNewInstance: { id: 'app.nav.create-new-instance', defaultMessage: 'Create new instance' },
	skinSelector: { id: 'app.skins.title', defaultMessage: 'Skin selector' },
	screenshots: { id: 'app.nav.screenshots', defaultMessage: 'Screenshots' },
})

type Route = typeof AppRoute.Type

const SERVER_PAGES: ReadonlySet<Route['_tag']> = new Set([
	'ServerManageOverview',
	'ServerManagePlay',
	'ServerManageContent',
	'ServerManageFiles',
	'ServerManageBackups',
	'ServerManageAccess',
	'ServerManageHistory',
])

/**
 * Browse or a project page installing to something: an instance (`?i=`), a server's (`core`) or
 * neither. The old rail lit that thing's section, not Discover.
 */
const installTarget = (route: Route) => {
	switch (route._tag) {
		case 'Browse':
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery': {
			const { i, core } = route.search
			return core !== undefined ? 'server' : i !== undefined ? 'instance' : 'none'
		}
		default:
			return undefined
	}
}

/**
 * One square button of the rail: a link when `href` is given, else a button sending `onClick`.
 * `primary` is the page itself, `subpage` one under it.
 */
const NavButton = <M>(
	h: Html.H<M>,
	{
		label,
		href,
		onClick,
		primary = false,
		subpage = false,
		disabled = false,
	}: {
		readonly label: string
		readonly href?: string
		readonly onClick?: M
		readonly primary?: boolean
		readonly subpage?: boolean
		readonly disabled?: boolean
	},
	...icon: View.Children<M, never>
) =>
	Tooltip(h, {
		key: label,
		text: label,
		side: 'right',
		trigger: (href !== undefined
			? h.a.attr('href', href)
			: onClick !== undefined
				? h.button.attr('type', 'button').disabled(disabled).on('click', onClick)
				: h.button.attr('type', 'button').disabled(disabled)
		)
			.class(
				'nav-button flex h-12 w-12 cursor-pointer items-center justify-center rounded border-none bg-transparent text-2xl text-secondary transition-colors hover:bg-button-bg hover:text-contrast',
				primary && 'nav-button--active',
				subpage && 'bg-button-bg text-contrast',
				disabled && 'disabled',
			)
			.attrs({ draggable: 'false', 'aria-label': label })
			.children(...icon),
	})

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
	const target = installTarget(route)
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
					subpage: target === 'instance',
				},
				PlayIcon(h).class('ml-0.5'),
			),
			NavButton(
				h,
				{
					label: intl.formatMessage(commonMessages.discoverContentLabel),
					href: AppRoute.Browse.href({ params: { projectType: 'modpack' } }),
					primary: route._tag === 'Browse' && target === 'none',
					subpage: route._tag !== 'Browse' && target === 'none',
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
					props: { activeInstanceId: 'id' in route.params ? route.params.id : null },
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
