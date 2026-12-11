import './app.css'

import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/cores'
import { Boot, Local } from '@amberite/client-runtime/local'
import { TooltipDirective } from '@amberite/effect-ui/components/floating/TooltipDirective'
import { NotificationPanel } from '@amberite/effect-ui/components/nav/NotificationPanel'
import { ProvideModalBehavior } from '@amberite/effect-ui/providers/modal-behavior'
import { Layer, Schema } from 'effect'
import { Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { RouteLoading } from './app/runtime/use-route-loading.ts'
import { OverlayScrollbarsMount } from './directives/overlayScrollbars.ts'
import { ListCores } from './features/cores/use-cores.ts'
import { AppVersion, crashablePage } from './features/crash/index.ts'
import { ServersLayers } from './features/servers/layers.ts'
import { ListServers, WatchCores } from './features/servers/linked-servers.ts'
import { BootLoaded } from './platform/os.ts'
import { AppNotificationsLive } from './providers/app-notifications.ts'
import { ProvidersLayers } from './providers/layers.ts'
import { GetAuthLive } from './providers/setup/auth.ts'
import { AppRoute } from './routes.ts'

// Each page is its own chunk, as each was a lazy route. Only its `import()` may name its module.
const ServersPage = Component.lazy('ServersPage', () =>
	import('./platform/adapters/hosting/servers-page.ts').then((module) => module.ServersPage),
)

const Message = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute },
	RetriedPage: {},
})

/** What each page takes: `ServersPage(h, page(h, model))`. A page that cannot show crashes. */
const page = (
	h: Html.H<typeof Message.Type>,
	{ route, generation }: { readonly route: typeof AppRoute.Type; readonly generation: number },
) => crashablePage(h, { generation, route: AppRoute.print(route), retried: Message.RetriedPage() })

/** App.vue's scope id, on each element it renders, for `app.css`. */
const scoped = 'data-v-a166a1aa'

/** The App's window: the shell around the page the route shows. */
export const App = Html.component({
	name: 'App',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({
		route: AppRoute,
		// Keys the page, so the crash screen's "Try again" builds it again from scratch.
		generation: Schema.Number,
	}),
	message: Message,
	// The old `useCoreWatch`: the server list and the Cores' sockets stay current while the App is
	// open, so a page that shows them already knows.
	queries: {
		servers: { query: ListServers, args: () => ({}) },
		sockets: { query: WatchCores, args: () => ({}) },
	},
})
	.make({
		init: ($) => ({ route: $.props.route, generation: 0 }),
		update: {
			ChangedRoute: ($, { route }) => $.evolve({ route }),
			RetriedPage: ($) => $.evolve({ generation: (generation) => generation + 1 }),
		},
		subscriptions: ({ model }) => [
			Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
		],
		// Vue mounted App.vue's roots in `#app`; this renders `#app` and mounts on `body`.
		view: (h, model) =>
			// PORT: `noblur: !appTheme.advancedRendering`, from the theme store.
			ProvideModalBehavior(h, {
				props: { noblur: false },
				view: () =>
					h.div.id('app').children(
						TooltipDirective(h, {}),
						// PORT: SplashScreen.
						h.div.id('teleports'),
						// PORT: AccountSwitchOverlay, the title bar, nav, sidebar, panels and the root modals.
						h.div.attr(scoped, '').class('app-grid-layout relative'),
						h.div
							.attr(scoped, '')
							.class('app-contents sidebar-enabled')
							.children(
								h.div
									.attr(scoped, '')
									.class('app-viewport flex-grow router-view')
									.attr('data-overlayscrollbars-initialize', '')
									.onMount(
										OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }),
									)
									.children(
										RouteLoading(h, { props: { route: model.route } }),
										h.div
											.attr(scoped, '')
											.id('background-teleport-target')
											.class('absolute h-full -z-10 rounded-tl-[--radius-xl] overflow-hidden')
											.style({ width: 'calc(100% - var(--right-bar-width))' }),
										// One case per page. Porting a page replaces its `null` with the lazy page.
										AppRoute.match(model.route, {
											// PORT: pages/Index.vue
											Home: () => null,
											Servers: () => ServersPage(h, page(h, model)),
											// PORT: platform/adapters/hosting/manage/layout.vue with overview-page.vue
											ServerManageOverview: () => null,
											// PORT: platform/adapters/hosting/manage/play-page.vue
											ServerManagePlay: () => null,
											// PORT: platform/adapters/hosting/manage/content-page.vue
											ServerManageContent: () => null,
											// PORT: platform/adapters/hosting/manage/files-page.vue
											ServerManageFiles: () => null,
											// PORT: platform/adapters/hosting/manage/backups-page.vue
											ServerManageBackups: () => null,
											// PORT: platform/adapters/hosting/manage/access-page.vue
											ServerManageAccess: () => null,
											// PORT: platform/adapters/hosting/manage/history-page.vue
											ServerManageHistory: () => null,
											// PORT: platform/adapters/browse/browse-page.vue
											Browse: () => null,
											// PORT: pages/Skins.vue
											Skins: () => null,
											// PORT: pages/Screenshots.vue
											Screenshots: () => null,
											// PORT: pages/User.vue
											User: () => null,
											// PORT: pages/User.vue, with its projectType
											UserProjects: () => null,
											// PORT: pages/project/Index.vue with Description.vue
											Description: () => null,
											// PORT: pages/project/Index.vue with Versions.vue
											Versions: () => null,
											// PORT: pages/project/Index.vue with Version.vue
											Version: () => null,
											// PORT: pages/project/Index.vue with Gallery.vue
											Gallery: () => null,
											// PORT: pages/instance/layout.vue with content/index.vue
											InstanceContent: () => null,
											// PORT: pages/instance/layout.vue with worlds/index.vue
											InstanceWorlds: () => null,
											// PORT: pages/instance/layout.vue with share/index.vue
											InstanceShare: () => null,
											// PORT: pages/instance/layout.vue with history/index.vue
											InstanceHistory: () => null,
											// PORT: pages/instance/layout.vue with content/index.vue, filtered
											InstanceContentFilter: () => null,
											// PORT: pages/instance/layout.vue with files/index.vue
											InstanceFiles: () => null,
											// PORT: pages/instance/layout.vue with screenshots/index.vue
											InstanceScreenshots: () => null,
											// PORT: pages/instance/layout.vue with logs/index.vue
											InstanceLogs: () => null,
											// vue-router had no catch-all: an unknown path showed no page.
											NotFound: () => null,
										}),
									),
								// PORT: app/shell/sidebar/index.vue. Its root alone: its height and mt-px set the page's,
								// and its edge shadow falls on the page.
								h.div.class(
									"app-sidebar mt-px relative flex h-[calc(100vh-var(--top-bar-height))] w-[300px] shrink-0 flex-col overflow-visible border-0 border-l border-solid border-divider before:pointer-events-none before:absolute before:inset-y-0 before:-left-8 before:w-8 before:content-['']",
									'before:shadow-[-15px_0_15px_-15px_rgba(0,0,0,0.1)_inset]',
								),
							),
						// PORT: I18nDebugPanel. `hasSidebar` is `sidebarVisible`: the toggle_sidebar setting, or a
						// browse, project or user page.
						NotificationPanel(h, { props: { hasSidebar: true } }),
						// PORT: PopupNotificationPanel and the modals App.vue rendered after it.
					),
			}),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				BootLoaded,
				GetAuthLive,
				ListCores.layer,
				ServersLayers,
				AppNotificationsLive,
				ProvidersLayers,
				AppVersion.layer,
			).pipe(
				Layer.provideMerge(Cores.layer),
				Layer.provideMerge(Backend.layer),
				Layer.provideMerge(Boot.layer),
				Layer.provideMerge(Local.layer),
				// The App's own server always answers; a window it doesn't is not usable.
				Layer.orDie,
			),
		),
	)
