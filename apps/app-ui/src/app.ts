import './app.css'

import { TooltipDirective } from '@amberite/effect-ui/components/floating/TooltipDirective'
import { NotificationPanel } from '@amberite/effect-ui/components/nav/NotificationPanel'
import { ProvideModalStack } from '@amberite/effect-ui/composables/modal-stack'
import { ProvideI18n, I18n } from '@amberite/effect-ui/providers/i18n'
import { ProvideModalBehavior } from '@amberite/effect-ui/providers/modal-behavior'
import { FloatingMenus } from '@amberite/effect-ui/providers/floating-menu'
import {
	DismissTooltip,
	ProvideActiveTooltip,
	TooltipPanel,
	Tooltips,
} from '@amberite/effect-ui/providers/tooltip'
import {
	NotificationChange,
	Notifications,
	ProvideNotifications,
} from '@amberite/effect-ui/providers/web-notifications'
import { AppEvents } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from './directives/overlayScrollbars.ts'
import { englishIntl } from './i18n.ts'
import { NotPorted } from './pages/not-ported.ts'
import { AppRoute } from './routes.ts'
import { NavRail } from './shell/nav.ts'
import { Sidebar } from './shell/sidebar.ts'
import { Startup } from './shell/startup.ts'
import { ApplyTheme, ColorTheme, ProvideTheme } from './shell/theme.ts'
import { TitleBar } from './shell/title-bar.ts'
import { WindowControls } from './shell/window-controls.ts'

const ShellMessage = UiSchema.TaggedEnum({
	ClickedBack: {},
	ClickedForward: {},
	ClickedNotPorted: { what: Schema.String },
	OpenedDeepLink: { url: Schema.String },
})

/** `modrinth://mod/sodium` as the route of `/mod/sodium`, if the App has one. */
const deepLinkRoute = (url: string) =>
	AppRoute.resolve(`/${url.replace(/^modrinth:\/\//, '').replace(/^\/+/, '')}`).pipe(
		Option.map(({ route }) => route),
	)

/**
 * The window around the page: the nav rail, the title bar, the page's viewport and the sidebar,
 * with the notifications and the one tooltip over them.
 */
const Shell = Html.component({
	name: 'Shell',
	props: Schema.Struct({ route: AppRoute, windowControls: Schema.Boolean }),
	model: Schema.Null,
	message: ShellMessage,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedBack: ($) => $.run(Router.Back.make({}).pipe(Command.asNoop)),
		ClickedForward: ($) => $.run(Router.Forward.make({}).pipe(Command.asNoop)),
		// PORT: the creation flow, the settings modal and sign-in open here.
		ClickedNotPorted: ($, { what }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: { title: `${what} is not ported yet`, type: 'info', autoCloseMs: 5000 },
				}),
			),
		OpenedDeepLink: ($, { url }) =>
			Option.match(deepLinkRoute(url), {
				onNone: () => $.model,
				onSome: (route) => $.run(Router.push(AppRoute, route).pipe(Command.asNoop)),
			}),
	},
	subscriptions: () => [
		Subscription.make('deep-links', null, () =>
			Stream.unwrap(
				Effect.map(AppEvents.AppEvents, (events) =>
					Stream.map(events.deepLinks, (url) => ShellMessage.OpenedDeepLink({ url })),
				),
			),
		),
	],
	view: (h) => {
		const { route, windowControls } = h.props
		const intl = h.reads.intl
		return h.div.class('contents').children(
			TooltipDirective(h, {}),
			h.div.id('teleports'),
			h.div.class('app-grid-layout relative').children(
				NavRail(h, {
					route,
					intl,
					onCreateInstance: ShellMessage.ClickedNotPorted({ what: 'Creating an instance' }),
					onOpenSettings: ShellMessage.ClickedNotPorted({ what: 'Settings' }),
					onSignIn: ShellMessage.ClickedNotPorted({ what: 'Signing in' }),
				}),
				TitleBar(h, {
					intl,
					windowControls,
					onBack: ShellMessage.ClickedBack(),
					onForward: ShellMessage.ClickedForward(),
				}),
			),
			h.div.class('app-contents sidebar-enabled').children(
				h.main
					.class('app-viewport router-view grow')
					.attr('data-overlayscrollbars-initialize', '')
					.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
					.children(
						// PORT: the route loading bar.
						h.div
							.id('background-teleport-target')
							.class('absolute -z-10 h-full overflow-hidden rounded-tl-(--radius-xl)')
							.style({ width: 'calc(100% - var(--right-bar-width))' }),
						// One case per page. Porting a page replaces its `NotPorted` with the page,
						// keyed by its path so a new path starts it fresh.
						AppRoute.match(route, {
							Home: (route) => notPorted(h, route),
							Servers: (route) => notPorted(h, route),
							ServerManageOverview: (route) => notPorted(h, route),
							ServerManagePlay: (route) => notPorted(h, route),
							ServerManageContent: (route) => notPorted(h, route),
							ServerManageFiles: (route) => notPorted(h, route),
							ServerManageBackups: (route) => notPorted(h, route),
							ServerManageAccess: (route) => notPorted(h, route),
							ServerManageHistory: (route) => notPorted(h, route),
							Browse: (route) => notPorted(h, route),
							Skins: (route) => notPorted(h, route),
							Screenshots: (route) => notPorted(h, route),
							User: (route) => notPorted(h, route),
							UserProjects: (route) => notPorted(h, route),
							Description: (route) => notPorted(h, route),
							Versions: (route) => notPorted(h, route),
							Version: (route) => notPorted(h, route),
							Gallery: (route) => notPorted(h, route),
							InstanceContent: (route) => notPorted(h, route),
							InstanceWorlds: (route) => notPorted(h, route),
							InstanceShare: (route) => notPorted(h, route),
							InstanceHistory: (route) => notPorted(h, route),
							InstanceContentFilter: (route) => notPorted(h, route),
							InstanceFiles: (route) => notPorted(h, route),
							InstanceScreenshots: (route) => notPorted(h, route),
							InstanceLogs: (route) => notPorted(h, route),
							NotFound: (route) => notPorted(h, route),
						}),
					),
				Sidebar(h, { visible: true }),
			),
			NotificationPanel(h, { props: { hasSidebar: true } }),
			windowControls && WindowControls(h, {}),
		)
	},
})

const notPorted = <M>(h: Html.H<M>, route: typeof AppRoute.Type) =>
	NotPorted(h, { key: AppRoute.printPath(route), props: { path: AppRoute.print(route) } })

const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } })

/**
 * The App's root: it follows the route and owns what every page shares (the theme, the
 * translations, notifications, the modal stack and the tooltip), then draws the `Shell` once the
 * App has started.
 */
export const App = Html.component({
	name: 'App',
	props: Schema.Struct({
		route: AppRoute,
		theme: ColorTheme,
		/** The window has no native title bar, so the App draws its controls. */
		windowControls: Schema.Boolean,
	}),
	model: Schema.Struct({ route: AppRoute }),
	message: AppMessage,
})
	.make({
		init: ($) => ({ route: $.props.route }),
		update: (_, { route }) => ({ route }),
		subscriptions: ({ model }) => [
			Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
		],
		view: (h, model) =>
			ProvideTheme(h, {
				props: { initial: h.props.theme },
				view: () =>
					// PORT: the language setting picks the locale, through `LoadLocale` (`i18n.ts`).
					ProvideI18n(h, {
						props: { intl: englishIntl },
						view: () =>
							ProvideNotifications(h, {
								view: () =>
									ProvideModalStack(h, {
										view: () =>
											ProvideActiveTooltip(h, {
												view: () =>
													// PORT: `noblur` follows the advanced rendering setting.
													ProvideModalBehavior(h, {
														props: { noblur: false },
														view: () =>
															Startup(h, {
																props: { windowControls: h.props.windowControls },
																slots: {
																	default: Shell(h, {
																		props: {
																			route: model.route,
																			windowControls: h.props.windowControls,
																		},
																	}),
																},
															}),
													}),
											}),
									}),
							}),
					}),
			}),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ApplyTheme.layer,
				FloatingMenus.layer,
				Layer.provideMerge(
					Layer.mergeAll(DismissTooltip.layer, TooltipPanel.layer),
					Tooltips.layer,
				),
			),
		),
	)
