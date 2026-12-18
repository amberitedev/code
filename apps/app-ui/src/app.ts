import './app.css'

import * as queryCache from '@amberite/client-runtime/queryCache'
import { Session } from '@amberite/client-runtime/session'
import { NotificationPanel } from '@amberite/effect-ui/components/nav/NotificationPanel'
import { ProvideI18n, I18n } from '@amberite/effect-ui/providers/i18n'
import { ProvideModalBehavior } from '@amberite/effect-ui/providers/modal-behavior'
import {
	NotificationChange,
	Notifications,
	ProvideNotifications,
} from '@amberite/effect-ui/providers/notifications'
import { AppEvents } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ToastProvider, Toaster, ToasterRelay, TooltipProvider } from 'effect/ui/kit'

import { Clients } from './clients.ts'
import { englishIntl } from './i18n.ts'
import { InstanceHistoryPage, InstanceSharePage } from './pages/instance-sharing.ts'
import { BrowsePage } from './browse/BrowsePage.ts'
import { ProjectPage, type ProjectTab } from './project/ProjectPage.ts'
import { UserPage } from './project/UserPage.ts'
import { InstanceContentPage } from './pages/instance/content.ts'
import { InstanceFilesPage } from './pages/instance/files.ts'
import { NotPorted } from './pages/not-ported.ts'
import { ShareInvitePage } from './pages/share-invite.ts'
import { ShareInvites } from './sharing/components/ShareInvites.ts'
import { AppRoute } from './routes.ts'
import { NavRail } from './shell/nav.ts'
import { Startup } from './shell/startup.ts'
import { ApplyTheme, ColorTheme, ProvideTheme } from './shell/theme.ts'
import { TitleBar } from './shell/title-bar.ts'
import { WindowControls } from './shell/window-controls.ts'

const ShellMessage = UiSchema.TaggedEnum({
	ClickedBack: {},
	ClickedForward: {},
	ClickedNotPorted: { what: Schema.String },
	OpenedDeepLink: { url: Schema.String },
	ChangedAccount: { userId: Schema.NullOr(Schema.String) },
})

/** `modrinth://mod/sodium` as the route of `/mod/sodium`, if the App has one. */
const deepLinkRoute = (url: string) =>
	AppRoute.resolve(`/${url.replace(/^modrinth:\/\//, '').replace(/^\/+/, '')}`).pipe(
		Option.map(({ route }) => route),
	)

/**
 * The window around the page: the nav rail, the title bar, the page's viewport and the sidebar.
 * It follows who is signed in, so each account gets its own query cache.
 */
const ShellView = Html.component({
	name: 'Shell',
	props: Schema.Struct({ route: AppRoute, windowControls: Schema.Boolean }),
	model: Schema.Struct({ userId: Schema.NullOr(Schema.String) }),
	message: ShellMessage,
	reads: { intl: I18n },
}).make({
	init: () => ({ userId: null }),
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
		ChangedAccount: ($, { userId }) => $.evolve({ userId }),
		OpenedDeepLink: ($, { url }) =>
			Option.match(deepLinkRoute(url), {
				onNone: () => $.model,
				onSome: (route) => $.run(Router.push(AppRoute, route).pipe(Command.asNoop)),
			}),
	},
	subscriptions: () => [
		Subscription.make('account', null, () =>
			Stream.unwrap(
				Effect.map(Session, ({ signedIn }) =>
					Stream.map(SubscriptionRef.changes(signedIn), (signedIn) =>
						ShellMessage.ChangedAccount({ userId: signedIn?.userId ?? null }),
					),
				),
			),
		),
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
				// One case per page. Porting a page replaces its `NotPorted` with the page, keyed by
				// its path so a new path starts it fresh. Each page draws itself in a `PageLayout`.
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
					Browse: (route) =>
						BrowsePage(h, {
							key: AppRoute.print(route),
							props: {
								projectType: route.params.projectType,
								...(route.search.i === undefined ? {} : { instanceId: route.search.i }),
								...(route.search.core === undefined ? {} : { coreId: route.search.core }),
							},
						}),
					Skins: (route) => notPorted(h, route),
					Screenshots: (route) => notPorted(h, route),
					User: (route) =>
						UserPage(h, { key: `user:${route.params.user}`, props: { user: route.params.user } }),
					UserProjects: (route) =>
						UserPage(h, {
							key: `user:${route.params.user}`,
							props: { user: route.params.user, projectType: route.params.projectType },
						}),
					Description: (route) => projectPage(h, 'description', route),
					Versions: (route) => projectPage(h, 'versions', route),
					Version: (route) => projectPage(h, 'version', route, route.params.version),
					Gallery: (route) => projectPage(h, 'gallery', route),
					InstanceContent: (route) =>
						InstanceContentPage(h, {
							key: AppRoute.printPath(route),
							props: { instanceId: route.params.id },
						}),
					InstanceWorlds: (route) => notPorted(h, route),
					InstanceShare: (route) => InstanceSharePage(h, { instanceId: route.params.id }),
					InstanceHistory: (route) => InstanceHistoryPage(h, { instanceId: route.params.id }),
					InstanceContentFilter: (route) =>
						InstanceContentPage(h, {
							key: AppRoute.printPath(route),
							props: { instanceId: route.params.id, projectType: route.params.type },
						}),
					InstanceFiles: (route) =>
						InstanceFilesPage(h, {
							key: AppRoute.printPath(route),
							props: { instanceId: route.params.id },
						}),
					InstanceScreenshots: (route) => notPorted(h, route),
					InstanceLogs: (route) => notPorted(h, route),
					ShareInvite: (route) =>
						ShareInvitePage(h, {
							key: AppRoute.printPath(route),
							props: { inviteId: route.params.inviteId },
						}),
					NotFound: (route) => notPorted(h, route),
				}),
			),
			ShareInvites(h, {}),
			windowControls && WindowControls(h, {}),
		)
	},
})

const Shell = Component.provide(ShellView, {
	key: (_, model) => model.userId,
	layer: queryCache.layer,
})

const notPorted = <M>(h: Html.H<M>, route: typeof AppRoute.Type) =>
	NotPorted(h, { key: AppRoute.printPath(route), props: { path: AppRoute.print(route) } })

// One page per project and target, so switching its tabs keeps what it loaded.
const projectPage = <M>(
	h: Html.H<M>,
	tab: ProjectTab,
	route: {
		readonly params: { readonly id: string }
		readonly search: { readonly i?: string | undefined; readonly core?: string | undefined }
	},
	versionId?: string,
) =>
	ProjectPage(h, {
		key: `project:${route.params.id}:${route.search.i ?? ''}:${route.search.core ?? ''}`,
		props: {
			id: route.params.id,
			tab,
			...(versionId === undefined ? {} : { versionId }),
			...(route.search.i === undefined ? {} : { instanceId: route.search.i }),
			...(route.search.core === undefined ? {} : { coreId: route.search.core }),
		},
	})

const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } })

/**
 * The App's root: it follows the route and owns what every page shares (the clients, the theme,
 * the translations, notifications and tooltips), then draws the `Shell` once the App has started.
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
							TooltipProvider(h, {
								view: () =>
									ToastProvider(h, {
										// The old panel showed every notification, so none waits behind a limit.
										props: { swipeDirections: ['right'], limit: 100 },
										view: (toastProvider) =>
											ProvideNotifications(h, {
												props: { open: toastProvider.toasts.map(({ id }) => id) },
												view: (notifications) =>
													h.div.class('contents').children(
														ToasterRelay(h, {}),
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
														NotificationPanel(h, toastProvider, notifications, {
															hasSidebar: true,
														}),
													),
											}),
									}),
							}),
					}),
			}),
	})
	.pipe(Component.provide(Layer.mergeAll(ApplyTheme.layer, Toaster.layer, Clients)))
