import * as Schema from 'effect/Schema'
import { Head, Router, UiSchema } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'

import { SiteFooter } from './components/SiteFooter.ts'
import { SiteNav } from './components/SiteNav.ts'
import { VariantSwitcher } from './components/VariantSwitcher.ts'
import { variants } from './landings/index.ts'
import { origin } from './lib/site.ts'
import { AppPage } from './pages/app.ts'
import { ApprovePage } from './pages/approve.ts'
import { CorePage } from './pages/core.ts'
import { NotFoundPage } from './pages/not-found.ts'
import { AppRoute } from './routes.ts'

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } })

const landing = {
	title: 'Amberite: a Minecraft launcher that hosts for your friends',
	description:
		'A Minecraft launcher that installs your mods and hosts servers for your friends on a machine you own. Free and open source.',
}

const about = (route: AppRoute) =>
	AppRoute.match(route, {
		Home: () => landing,
		Variant: () => landing,
		App: () => ({ ...landing, title: 'Amberite App' }),
		Core: () => ({
			title: 'Amberite Core',
			description:
				'The Core runs your Minecraft servers on a machine you own. One command installs it.',
		}),
		Approve: () => ({ ...landing, title: 'Add a Core to Amberite' }),
		NotFound: () => ({ ...landing, title: 'Not found' }),
	})

const Landing = <M>(h: Html.H<M>, id: (typeof variants)[number]['id']) => [
	...variants.filter((variant) => variant.id === id).map(({ view }) => view(h)),
	VariantSwitcher(h, id),
]

export const App = Html.component({
	name: 'App',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({ route: AppRoute }),
	message: Message,
}).make({
	init: ($) => ({ route: $.props.route }),
	update: { ChangedRoute: ($, { route }) => $.evolve({ route }) },
	subscriptions: ({ model }) => [
		Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
	],
	head: ({ model }) => {
		const { title, description } = about(model.route)
		return [
			Head.title(title),
			HtmlHead.lang('en'),
			HtmlHead.meta({ name: 'description', content: description }),
			HtmlHead.meta({ property: 'og:title', content: title }),
			HtmlHead.meta({ property: 'og:description', content: description }),
			// Search engines get the site once it has its own domain, never a workers.dev or local copy.
			...(/\.workers\.dev$|localhost/.test(origin)
				? [HtmlHead.meta({ name: 'robots', content: 'noindex' })]
				: []),
		]
	},
	view: (h, { route }) => {
		const page = AppRoute.match(route, {
			Home: () => null,
			Variant: () => null,
			App: () => AppPage(h),
			Core: () => CorePage(h),
			Approve: ({ search }) => ApprovePage(h, search.code),
			NotFound: () => NotFoundPage(h),
		})
		return h.div(
			SiteNav(h, route),
			page === null
				? Landing(h, route._tag === 'Variant' ? route.params.variant : '1')
				: h.div.class('page').children(h.main.class('wrap').children(page), SiteFooter(h)),
		)
	},
})
