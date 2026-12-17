import { Tooltip } from '@amberite/effect-ui/components/floating/Tooltip'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import type { VIntl } from '@amberite/effect-ui/composables/i18n'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import ImageIcon from '@modrinth/assets/icons/image.svg?view'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ServerStackIcon from '@modrinth/assets/icons/server-stack.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import ShirtIcon from '@modrinth/assets/icons/shirt.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'

const messages = defineMessages({
	home: { id: 'app.nav.home', defaultMessage: 'Home' },
	modrinthHosting: { id: 'app.nav.modrinth-hosting', defaultMessage: 'Servers' },
	createNewInstance: { id: 'app.nav.create-new-instance', defaultMessage: 'Create new instance' },
	skinSelector: { id: 'app.skins.title', defaultMessage: 'Skin selector' },
	screenshots: { id: 'app.nav.screenshots', defaultMessage: 'Screenshots' },
	signIn: { id: 'app.nav.sign-in-to-modrinth-account', defaultMessage: 'Sign into Modrinth' },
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
	'ServerManageFiles',
	'ServerManageBackups',
	'ServerManageAccess',
	'ServerManageHistory',
])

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
export const NavRail = <M>(
	h: Html.H<M>,
	{
		route,
		intl,
		onCreateInstance,
		onOpenSettings,
		onSignIn,
	}: {
		readonly route: Route
		readonly intl: VIntl
		readonly onCreateInstance: M
		readonly onOpenSettings: M
		readonly onSignIn: M
	},
) =>
	h.nav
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
					primary: route._tag === 'Browse',
					subpage: PROJECT_PAGES.has(route._tag),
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
					subpage: SERVER_PAGES.has(route._tag),
				},
				ServerStackIcon(h),
			),
			// PORT: the quick instance switcher's recent instances go above this divider.
			h.div.class('flex min-h-0 flex-1 flex-col gap-1').children(
				h.div
					.class('flex shrink-0 items-center justify-center py-2')
					.attrs({ role: 'separator', 'aria-orientation': 'horizontal' })
					.children(h.div.class('h-px w-8 bg-surface-5')),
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
			// PORT: a signed-in account shows its avatar and the account menu here.
			NavButton(
				h,
				{ label: intl.formatMessage(messages.signIn), onClick: onSignIn },
				LogInIcon(h).class('text-brand'),
			),
		)
