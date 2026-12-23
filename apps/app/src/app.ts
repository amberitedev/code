import './app.css'

import { Desktop } from '@amberite/client-runtime/desktop'
import { JoinSource, ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import * as queryCache from '@amberite/client-runtime/queryCache'
import { Session } from '@amberite/client-runtime/session'
import { NotificationPanel } from '@amberite/ui/components/nav/NotificationPanel'
import { PopupNotificationPanel } from '@amberite/ui/components/nav/PopupNotificationPanel'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { ProvideI18n, I18n, VIntlSchema } from '@amberite/ui/providers/i18n'
import { ProvideModalBehavior } from '@amberite/ui/providers/modal-behavior'
import {
	NotificationChange,
	Notifications,
	ProvideNotifications,
} from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, Mount, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ToastProvider, Toaster, ToasterRelay, TooltipProvider } from 'effect/ui/kit'

import {
	BrowserSignIn,
	EndedBrowserSignIn,
	ProvideBrowserSignIn,
} from './account/browser-sign-in.ts'
import { AccountButton } from './account/components/AccountButton.ts'
import { SignInRequiredModal } from './account/components/SignInRequiredModal.ts'
import { englishIntl, LoadLocale } from './i18n.ts'
import { BrowsePage } from './browse/BrowsePage.ts'
import { ProjectPage, type ProjectTab } from './project/ProjectPage.ts'
import { UserPage } from './project/UserPage.ts'
import { HomePage } from './pages/HomePage.ts'
import { InstancePage } from './pages/instance/InstancePage.ts'
import { NotFoundPage } from './pages/not-found.ts'
import { ScreenshotsPage } from './pages/ScreenshotsPage.ts'
import { ServerPage } from './pages/server.ts'
import { ServersPage } from './pages/servers.ts'
import { ShareInvitePage } from './pages/share-invite.ts'
import { NewInstanceModal } from './playing/components/NewInstanceModal.ts'
import { ModpackAlreadyInstalledModal } from './content/components/ModpackAlreadyInstalledModal.ts'
import type { FilesPlace } from './files/FileList.ts'
import type { ServerTab } from './servers/components/ServerManage.ts'
import { syncPreferences } from './settings/preferences-sync.ts'
import { SettingsModal, SettingsTab } from './settings/SettingsModal.ts'
import { SkinsPage } from './skins/SkinsPage.ts'
import { InstallShare } from './sharing/components/JoinShare.ts'
import { ShareFailed, shareFailedNotification } from './sharing/share-errors.ts'
import { AppPushes } from './sharing/components/AppPushes.ts'
import { ShareInvites } from './sharing/components/ShareInvites.ts'
import { ProvidePushes } from './sharing/pushes.ts'
import { AppRoute } from './routes.ts'
import { NavRail } from './shell/nav.ts'
import { crashOf, CrashScreen, type PageFallback } from './shell/CrashScreen.ts'
import { pageOf, PageReady, PENDING_PAGE } from './shell/page-hold.ts'
import { PageLoadingBar } from './shell/page-layout.ts'
import { Sidebar } from './shell/sidebar.ts'
import {
	ClosedNewInstance,
	ConfirmedDuplicateInstance,
	CreateNewInstance,
	DismissedDuplicateInstance,
	NewInstance,
	NewInstanceLayer,
	NewInstanceRequest,
	NewInstanceTab,
	OpenedNewInstance,
	ProvideNewInstance,
} from './shell/new-instance.ts'
import {
	ClosedSettings,
	OpenedSettings,
	ProvideSettings,
	SelectedSettingsTab,
	Settings,
} from './shell/open-settings.ts'
import { OpenedLinks } from './shell/opened-links.ts'
import { AppPopups, ProvidePopups } from './shell/popups.ts'
import { Startup } from './shell/startup.ts'
import { ApplyTheme, ColorTheme, ProvideTheme } from './shell/theme.ts'
import { TitleBar } from './shell/title-bar.ts'
import { Warnings } from './shell/warnings.ts'
import { DebugExportsLayer, ProvideDebugExports } from './troubleshooting/debug-exports.ts'
import { SetDecorations, WindowControls } from './shell/window-controls.ts'

const messages = defineMessages({
	syncFailedTitle: {
		id: 'settings.preferences.update-failed.title',
		defaultMessage: 'Failed to sync settings',
	},
	syncFailedText: {
		id: 'settings.preferences.update-failed.description',
		defaultMessage: 'Your settings could not be saved to your account. Please try again.',
	},
})

const ShellMessage = UiSchema.TaggedEnum({
	ClickedBack: {},
	ClickedForward: {},
	OpenedNewInstance: { tab: NewInstanceTab },
	ClosedNewInstance: {},
	RequestedCreate: { request: NewInstanceRequest },
	ConfirmedDuplicate: {},
	DismissedDuplicate: {},
	AcceptedShare: { source: JoinSource, preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	FailedShare: { failed: ShareFailed },
	Ignored: {},
	ChangedAccount: { userId: Schema.NullOr(Schema.String) },
	/** `tab` null reopens the tab last shown, on its list of tabs on a phone, as the old App did. */
	OpenedSettings: { tab: Schema.NullOr(SettingsTab) },
	SelectedSettingsTab: { tab: SettingsTab },
	ClosedSettings: {},
	EndedSignIn: {},
	FailedToSync: {},
	ChangedHideSidebar: { hidden: Schema.Boolean },
	ToggledSidebar: {},
	ChangedHistory: { index: Schema.Number, action: Schema.String },
	FollowedRoute: {},
	/** The page `page` names has rendered and finished loading out of sight. */
	ShowedPage: { page: Schema.String },
	RetriedPage: {},
})

/** Discover, project and user pages keep their sidebar, as in the old App. */
const keepsSidebar: ReadonlySet<(typeof AppRoute.Type)['_tag']> = new Set([
	'Browse',
	'Description',
	'Versions',
	'Version',
	'Gallery',
	'User',
	'UserProjects',
])
const sidebarAlwaysShown = (route: typeof AppRoute.Type) => keepsSidebar.has(route._tag)

/**
 * The window around the page: the nav rail, the title bar, the page's viewport and the sidebar.
 * It follows who is signed in, so each account gets its own query cache.
 */
const ShellView = Html.component({
	name: 'Shell',
	props: Schema.Struct({ route: AppRoute, windowControls: Schema.Boolean }),
	model: Schema.Struct({
		userId: Schema.NullOr(Schema.String),
		/** "Hide right sidebar": the sidebar starts closed, and the title bar can open it. */
		hideSidebar: Schema.Boolean,
		sidebarOpen: Schema.Boolean,
		/** Where the window sits in its history and how far it reaches, for the back and forward buttons. */
		historyIndex: Schema.Number,
		historyLast: Schema.Number,
		/**
		 * The route whose page is on screen. While the route names another page, that page loads
		 * unseen and this one stays, as the old App's `<Suspense>` kept it.
		 */
		shown: AppRoute,
		/** Counts the tries after a crash. Each builds the page again from nothing. */
		attempt: Schema.Number,
	}),
	message: ShellMessage,
	reads: { intl: I18n, newInstance: NewInstance, settings: Settings, signIn: BrowserSignIn },
}).make({
	init: ($) => ({
		shown: $.props.route,
		attempt: 0,
		userId: null,
		hideSidebar: false,
		sidebarOpen: true,
		historyIndex: 0,
		historyLast: 0,
	}),
	update: {
		ClickedBack: ($) => $.run(Router.Back.make({}).pipe(Command.asNoop)),
		ClickedForward: ($) => $.run(Router.Forward.make({}).pipe(Command.asNoop)),
		OpenedNewInstance: ($, { tab }) => $.send(NewInstance, OpenedNewInstance({ tab })),
		ClosedNewInstance: ($) => $.send(NewInstance, ClosedNewInstance()),
		RequestedCreate: ($, { request }) => $.send(NewInstance, CreateNewInstance({ request })),
		ConfirmedDuplicate: ($) => $.send(NewInstance, ConfirmedDuplicateInstance()),
		DismissedDuplicate: ($) => $.send(NewInstance, DismissedDuplicateInstance()),
		AcceptedShare: ($, { source, preview, sandbox }) =>
			$.run(
				InstallShare.make({ source, preview, sandbox }).pipe(
					Command.match({
						onSuccess: () => ShellMessage.Ignored(),
						onFailure: (failed) => ShellMessage.FailedShare({ failed }),
					}),
				),
			),
		FailedShare: ($, { failed }) =>
			$.send(Notifications, shareFailedNotification($.reads.intl, failed)),
		Ignored: ($) => $.model,
		ChangedAccount: ($, { userId }) => $.evolve({ userId }),
		OpenedSettings: ($, { tab }) => $.send(Settings, OpenedSettings({ tab })),
		SelectedSettingsTab: ($, { tab }) => $.send(Settings, SelectedSettingsTab({ tab })),
		ClosedSettings: ($) => $.send(Settings, ClosedSettings()),
		EndedSignIn: ($) => $.send(BrowserSignIn, EndedBrowserSignIn()),
		ChangedHideSidebar: ($, { hidden }) => $.evolve({ hideSidebar: hidden, sidebarOpen: !hidden }),
		ToggledSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
		FollowedRoute: ($) =>
			pageOf($.props.route) === pageOf($.model.shown)
				? $.evolve({ shown: $.props.route })
				: $.model,
		RetriedPage: ($) => $.evolve({ attempt: $.model.attempt + 1 }),
		ShowedPage: ($, { page }) =>
			page === pageOf($.props.route) ? $.evolve({ shown: $.props.route }) : $.model,
		// A push drops the entries ahead; going back or forward keeps them.
		ChangedHistory: ($, { index, action }) =>
			$.evolve({
				historyIndex: index,
				historyLast:
					action === 'pop' || action === 'replace' ? Math.max($.model.historyLast, index) : index,
			}),
		FailedToSync: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.syncFailedTitle),
						text: $.reads.intl.formatMessage(messages.syncFailedText),
						type: 'warning',
					},
				}),
			),
	},
	subscriptions: ({ props, model }) => [
		Subscription.make('preferences', model.userId, () =>
			model.userId === null
				? Stream.empty
				: Stream.map(syncPreferences(model.userId), () => ShellMessage.FailedToSync()),
		),
		Subscription.make('hide-sidebar', null, () =>
			Stream.unwrap(
				Effect.map(Desktop, (desktop) =>
					desktop.WatchClientSettings().pipe(
						Stream.map(({ toggleSidebar }) => toggleSidebar),
						Stream.changes,
						Stream.map((hidden) => ShellMessage.ChangedHideSidebar({ hidden })),
					),
				),
			).pipe(Stream.catchCause(() => Stream.empty)),
		),
		// A link in settings, such as a share's history, leaves settings for its page.
		Subscription.make('route', AppRoute.print(props.route), () =>
			Stream.make(ShellMessage.ClosedSettings(), ShellMessage.FollowedRoute()),
		),
		// Scroll, focus and announcements wait for the page that shows.
		pageOf(props.route) !== pageOf(model.shown) && Router.unsettled,
		Subscription.make('history', null, () =>
			Stream.unwrap(
				Effect.map(Router.Router, ({ changes }) =>
					Stream.map(changes, ({ index, action }) =>
						ShellMessage.ChangedHistory({ index, action }),
					),
				),
			),
		),
		Subscription.make('account', null, () =>
			Stream.unwrap(
				Effect.map(Session, ({ signedIn }) =>
					Stream.map(SubscriptionRef.changes(signedIn), (signedIn) =>
						ShellMessage.ChangedAccount({ userId: signedIn?.userId ?? null }),
					),
				),
			),
		),
	],
	view: (h, model) => {
		const { route, windowControls } = h.props
		const instanceSettingsTab = (tab: SettingsTab) => ShellMessage.OpenedSettings({ tab })
		const intl = h.reads.intl
		const sidebarShown = model.sidebarOpen || sidebarAlwaysShown(route)
		const pending = pageOf(route) === pageOf(model.shown) ? null : route
		const onScreen = pending === null ? route : model.shown
		// One case per page, keyed by its path where a new path starts it fresh. Each page draws
		// itself in a `PageLayout`, which sends any sidebar content of its own to the `Sidebar`.
		const page = (route: typeof AppRoute.Type) => {
			const fallback = (failure: AsyncResult.Failure<never, unknown>) =>
				CrashScreen(h, {
					key: 'crash',
					props: { ...crashOf(failure), route: AppRoute.print(route), canRetry: true },
					onEmit: { Retried: () => ShellMessage.RetriedPage() },
				})
			return AppRoute.match(route, {
				Home: () =>
					HomePage(h, {
						onCreateInstance: ShellMessage.OpenedNewInstance({ tab: 'setup-type' }),
						onImport: ShellMessage.OpenedNewInstance({ tab: 'import-instance' }),
						onOpenAppSettings: instanceSettingsTab,
						fallback,
					}),
				Servers: () =>
					ServersPage(h, {
						key: 'servers',
						fallback,
						props: {},
						onEmit: { CoreSettings: () => ShellMessage.OpenedSettings({ tab: 'cores' }) },
					}),
				ServerManageOverview: ({ params }) => server(h, fallback, params.id, 'overview'),
				ServerManagePlay: ({ params }) => server(h, fallback, params.id, 'play'),
				ServerManageContent: ({ params }) => server(h, fallback, params.id, 'content'),
				ServerManageContentFilter: ({ params }) =>
					server(h, fallback, params.id, 'content', { projectType: params.type }),
				ServerManageFiles: ({ params, search }) =>
					server(h, fallback, params.id, 'files', { files: search }),
				ServerManageBackups: ({ params }) => server(h, fallback, params.id, 'backups'),
				ServerManageAccess: ({ params }) => server(h, fallback, params.id, 'access'),
				ServerManageHistory: ({ params }) => server(h, fallback, params.id, 'history'),
				Browse: (route) =>
					BrowsePage(h, {
						key: AppRoute.print(route),
						fallback,
						props: {
							projectType: route.params.projectType,
							...(route.search.i === undefined ? {} : { instanceId: route.search.i }),
							...(route.search.core === undefined ? {} : { coreId: route.search.core }),
							filters: [...(route.search.f ?? []), ...(route.search.g ?? [])],
							dependencies: route.search.dep ?? [],
							hideInstalled: route.search.ai === 'true',
							fromTarget: 'id' in model.shown.params && model.shown.params.id === route.search.i,
						},
					}),
				Skins: () => SkinsPage(h, { fallback }),
				Screenshots: () => ScreenshotsPage(h, fallback),
				User: (route) =>
					UserPage(h, {
						key: `user:${route.params.user}`,
						fallback,
						props: { user: route.params.user },
						onEmit: { EditProfile: () => ShellMessage.OpenedSettings({ tab: 'profile' }) },
					}),
				UserProjects: (route) =>
					UserPage(h, {
						key: `user:${route.params.user}`,
						fallback,
						props: { user: route.params.user, projectType: route.params.projectType },
						onEmit: { EditProfile: () => ShellMessage.OpenedSettings({ tab: 'profile' }) },
					}),
				Description: (route) => projectPage(h, fallback, 'description', route),
				Versions: (route) => projectPage(h, fallback, 'versions', route),
				Version: (route) => projectPage(h, fallback, 'version', route, route.params.version),
				Gallery: (route) => projectPage(h, fallback, 'gallery', route),
				InstanceContent: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceWorlds: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceShare: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceHistory: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceContentFilter: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceFiles: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceScreenshots: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				InstanceLogs: (route) => InstancePage(h, route, instanceSettingsTab, fallback),
				ShareInvite: (route) =>
					ShareInvitePage(h, {
						key: AppRoute.printPath(route),
						fallback,
						props: { inviteId: route.params.inviteId },
						onEmit: {
							Accepted: ({ preview, sandbox }) =>
								ShellMessage.AcceptedShare({
									source: { _tag: 'Link', inviteId: route.params.inviteId },
									preview,
									sandbox,
								}),
						},
					}),
				NotFound: (route) =>
					NotFoundPage(h, {
						key: AppRoute.printPath(route),
						props: { path: AppRoute.print(route) },
					}),
			})
		}
		// Each page in its own cell of the grid, so a page loading unseen lays out as it will show.
		const pageSlot = (route: typeof AppRoute.Type, waiting: boolean) =>
			h.div
				.key(`${pageOf(route)}#${model.attempt}`)
				.class(
					'relative flex min-h-0 min-w-0 flex-col [grid-area:1/1]',
					waiting && 'pointer-events-none invisible',
				)
				.attr(PENDING_PAGE, waiting ? '' : undefined)
				.children(page(route))
		return h.div.class('contents').children(
			h.div.class('app-grid-layout relative').children(
				NavRail(h, {
					route,
					intl,
					onCreateInstance: ShellMessage.OpenedNewInstance({ tab: 'setup-type' }),
					onOpenSettings: ShellMessage.OpenedSettings({ tab: null }),
					account: AccountButton(h, {
						onEmit: {
							OpenFeatureFlags: () => ShellMessage.OpenedSettings({ tab: 'featureFlags' }),
						},
					}),
				}),
				TitleBar(h, {
					intl,
					route,
					windowControls,
					canGoBack: model.historyIndex > 0,
					canGoForward: model.historyIndex < model.historyLast,
					onBack: ShellMessage.ClickedBack(),
					onForward: ShellMessage.ClickedForward(),
					sidebarToggle:
						model.hideSidebar && !sidebarAlwaysShown(route)
							? { open: model.sidebarOpen, onToggle: ShellMessage.ToggledSidebar() }
							: null,
				}),
			),
			h.div.class('app-contents', sidebarShown && 'sidebar-enabled').children(
				pageSlot(onScreen, false),
				pending !== null &&
					pageSlot(pending, true).onMount(
						PageReady().pipe(Mount.map(() => ShellMessage.ShowedPage({ page: pageOf(pending) }))),
					),
				h.div
					.key('hold-bar')
					.class('contents')
					.children(PageLoadingBar(h, pending !== null)),
				Sidebar(h, { onLibrary: route._tag === 'Home' }).key('sidebar'),
			),
			ShareInvites(h, {}),
			windowControls && WindowControls(h, {}),
			SettingsModal(h, {
				props: h.reads.settings,
				onEmit: {
					Hide: () => ShellMessage.ClosedSettings(),
					Selected: ({ tab }) => ShellMessage.SelectedSettingsTab({ tab }),
				},
			}),
			SignInRequiredModal(h, {
				key: `sign-in:${h.reads.signIn.run}`,
				props: {
					open: h.reads.signIn.open,
					started: { addAccount: h.reads.signIn.addAccount },
				},
				onEmit: {
					Hide: () => ShellMessage.EndedSignIn(),
					SignedIn: () => ShellMessage.EndedSignIn(),
				},
			}),
			NewInstanceModal(h, {
				key: `new-instance:${h.reads.newInstance.run}`,
				props: {
					open: h.reads.newInstance.tab !== null,
					tab: h.reads.newInstance.tab ?? 'setup-type',
					project: h.reads.newInstance.project,
				},
				onEmit: {
					Closed: () => ShellMessage.ClosedNewInstance(),
					Create: ({ request }) => ShellMessage.RequestedCreate({ request }),
				},
			}),
			ModpackAlreadyInstalledModal(h, {
				key: 'new-instance-duplicate',
				props: { found: h.reads.newInstance.duplicate },
				onEmit: {
					Duplicate: () => ShellMessage.ConfirmedDuplicate(),
					Closed: () => ShellMessage.DismissedDuplicate(),
				},
			}),
		)
	},
})

const Shell = Component.provide(ShellView, {
	key: (_, model) => model.userId,
	layer: (userId) => Layer.mergeAll(queryCache.layer(userId), InstallShare.layer),
})

/** A server's page, keyed by the server so switching tabs keeps its state. */
const server = <M, R>(
	h: Html.H<M>,
	fallback: PageFallback<M, R>,
	id: string,
	tab: ServerTab,
	at: { readonly files?: FilesPlace; readonly projectType?: string } = {},
) => ServerPage(h, { key: `server/${id}`, fallback, props: { files: {}, ...at, id, tab } })

// One page per project and target, so switching its tabs keeps what it loaded.
const projectPage = <M, R>(
	h: Html.H<M>,
	fallback: PageFallback<M, R>,
	tab: ProjectTab,
	route: {
		readonly params: { readonly id: string }
		readonly search: { readonly i?: string | undefined; readonly core?: string | undefined }
	},
	versionId?: string,
) =>
	ProjectPage(h, {
		key: `project:${route.params.id}:${route.search.i ?? ''}:${route.search.core ?? ''}`,
		fallback,
		props: {
			id: route.params.id,
			tab,
			...(versionId === undefined ? {} : { versionId }),
			...(route.search.i === undefined ? {} : { instanceId: route.search.i }),
			...(route.search.core === undefined ? {} : { coreId: route.search.core }),
		},
	})

const AppMessage = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute },
	ChangedSettings: {
		locale: Schema.String,
		advancedRendering: Schema.Boolean,
		nativeDecorations: Schema.Boolean,
	},
	LoadedLocale: { intl: Schema.NullOr(VIntlSchema) },
})

/** What the App root follows of the settings, once per change. */
const followedSettings = Stream.unwrap(
	Effect.map(Desktop, (desktop) =>
		desktop.WatchClientSettings().pipe(
			Stream.map(({ locale, advancedRendering, nativeDecorations }) => ({
				locale,
				advancedRendering,
				nativeDecorations,
			})),
			Stream.changesWith(
				(a, b) =>
					a.locale === b.locale &&
					a.advancedRendering === b.advancedRendering &&
					a.nativeDecorations === b.nativeDecorations,
			),
		),
	),
).pipe(
	Stream.catchCause((cause) =>
		Stream.fromEffect(Effect.logWarning('Stopped following the settings', cause)).pipe(
			Stream.drain,
		),
	),
)

/**
 * The App's root: it follows the route and owns what every page shares (the clients, the theme,
 * the translations, notifications and tooltips), then draws the `Shell` once the App has started.
 */
export const App = Html.component({
	name: 'App',
	props: Schema.Struct({
		route: AppRoute,
		theme: ColorTheme,
		/**
		 * The window can go without a native title bar, and then the App draws its controls. macOS
		 * keeps its own.
		 */
		windowControls: Schema.Boolean,
	}),
	model: Schema.Struct({
		route: AppRoute,
		intl: VIntlSchema,
		noblur: Schema.Boolean,
		nativeDecorations: Schema.Boolean,
	}),
	message: AppMessage,
})
	.make({
		init: ($) => ({
			route: $.props.route,
			intl: englishIntl,
			noblur: false,
			nativeDecorations: false,
		}),
		update: {
			ChangedRoute: ($, { route }) => $.evolve({ route }),
			ChangedSettings: ($, { locale, advancedRendering, nativeDecorations }) => {
				const evolved = $.evolve({ noblur: !advancedRendering, nativeDecorations })
				// The window starts without its title bar (tauri.conf.json), so a change from there.
				const next =
					$.props.windowControls && nativeDecorations !== $.model.nativeDecorations
						? evolved.run(SetDecorations.make({ decorations: nativeDecorations }))
						: evolved
				return locale === $.model.intl.locale
					? next
					: next.run(
							LoadLocale.make({ locale }).pipe(
								Command.map((intl) =>
									AppMessage.LoadedLocale({
										intl: intl === undefined || Component.isNoop(intl) ? null : intl,
									}),
								),
							),
						)
			},
			LoadedLocale: ($, { intl }) => (intl === null ? $.model : $.evolve({ intl })),
		},
		subscriptions: ({ model }) => [
			Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
			Subscription.make('settings', null, () =>
				Stream.map(followedSettings, (settings) => AppMessage.ChangedSettings(settings)),
			),
		],
		view: (h, model) => {
			const windowControls = h.props.windowControls && !model.nativeDecorations
			return ProvideTheme(h, {
				props: { initial: h.props.theme },
				view: () =>
					ProvideI18n(h, {
						props: { intl: model.intl },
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
														ProvideModalBehavior(h, {
															props: { noblur: model.noblur },
															view: () =>
																Startup(h, {
																	props: { windowControls },
																	slots: {
																		default: ProvideNewInstance(h, {
																			view: () =>
																				ProvideBrowserSignIn(h, {
																					view: () =>
																						ProvideSettings(h, {
																							view: () =>
																								ProvideDebugExports(h, {
																									view: () =>
																										ProvidePopups(h, {
																											view: () =>
																												ProvidePushes(h, {
																													view: () =>
																														h.div.class('contents').children(
																															Shell(h, {
																																props: {
																																	route: model.route,
																																	windowControls,
																																},
																															}),
																															OpenedLinks(h, {}),
																															Warnings(h, {}),
																															AppPopups(h, {}),
																															AppPushes(h, {}),
																														),
																												}),
																										}),
																								}),
																						}),
																				}),
																		}),
																	},
																}),
														}),
														NotificationPanel(h, toastProvider, notifications, {
															hasSidebar: true,
														}),
														PopupNotificationPanel(h),
													),
											}),
									}),
							}),
					}),
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ApplyTheme.layer,
				LoadLocale.layer,
				SetDecorations.layer,
				Toaster.layer,
				NewInstanceLayer,
				DebugExportsLayer,
			),
		),
	)
