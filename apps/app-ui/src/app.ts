import './app.css'

import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/cores'
import { Boot, Local } from '@amberite/client-runtime/local'
import { LoadingBar } from '@amberite/effect-ui/components/base/LoadingBar'
import { Layer, Schema } from 'effect'
import { Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { OverlayScrollbarsMount } from './directives/overlayScrollbars.ts'
import { ListCores } from './features/cores/use-cores.ts'
import { ListServers } from './features/servers/linked-servers.ts'
import { ServersPage } from './platform/adapters/hosting/servers-page.ts'
import { GetAuthLive } from './providers/setup/auth.ts'
import { AppRoute } from './routes.ts'

const Message = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute },
})

/** App.vue's scope id, on each element it renders, for `app.css`. */
const scoped = 'data-v-a166a1aa'

/** The App's window: the shell around the page the route shows. */
export const App = Html.component({
	name: 'App',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({ route: AppRoute }),
	message: Message,
})
	.make({
		init: ($) => ({ route: $.props.route }),
		update: {
			ChangedRoute: ($, { route }) => $.evolve({ route }),
		},
		subscriptions: ({ model }) => [
			Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
		],
		// One root element, where App.vue had several. display: contents keeps it out of the layout.
		view: (h, model) =>
			h.div.style({ display: 'contents' }).children(
				// PORT: the rest of App.vue: title bar, nav, sidebar, modals and their teleports.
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
								h.div
									.attr(scoped, '')
									.class('loading-indicator-container h-8 fixed z-50 pointer-events-none')
									.style({
										top: 'calc(var(--top-bar-height))',
										left: 'calc(var(--left-bar-width))',
										width: 'calc(100% - var(--left-bar-width) - var(--right-bar-width))',
									})
									.children(LoadingBar(h, { active: false, position: 'absolute', throttle: 300 })),
								h.div
									.attr(scoped, '')
									.id('background-teleport-target')
									.class('absolute h-full -z-10 rounded-tl-[--radius-xl] overflow-hidden')
									.style({ width: 'calc(100% - var(--right-bar-width))' }),
								AppRoute.match(model.route, {
									Servers: () => ServersPage(h),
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
			),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(GetAuthLive, ListCores.layer, ListServers.layer).pipe(
				Layer.provideMerge(Cores.layer),
				Layer.provideMerge(Backend.layer),
				Layer.provideMerge(Boot.layer),
				Layer.provideMerge(Local.layer),
				// The App's own server always answers; a window it doesn't is not usable.
				Layer.orDie,
			),
		),
	)
