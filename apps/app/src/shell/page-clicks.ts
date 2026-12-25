import { Modrinth } from '@amberite/client-runtime/modrinth'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { Opener } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { PageLoadingBar } from './page-layout.ts'

const LinkedProject = Schema.Struct({
	url: Schema.String,
	slug: Schema.String,
	page: Schema.Literals(['Description', 'Versions', 'Gallery']),
	version: Schema.NullOr(Schema.String),
})
type LinkedProject = typeof LinkedProject.Type

/** A link to modrinth.com that the App has a page for. */
const ModrinthLink = UiSchema.TaggedEnum({
	User: { user: Schema.String, projectType: Schema.NullOr(Schema.String) },
	Project: LinkedProject.fields,
})
type ModrinthLink = typeof ModrinthLink.Type

const PROJECT_TYPES = new Set([
	'mod',
	'modpack',
	'resourcepack',
	'datapack',
	'plugin',
	'shader',
	'server',
	'project',
])

/** `part` of an address in plain text, or null when it is not one. */
const decoded = (part: string) => Option.getOrNull(Option.liftThrowable(decodeURIComponent)(part))

/** What `href` names on modrinth.com, or null when the App has no page for it. */
export const modrinthLink = (href: string): ModrinthLink | null => {
	const url = URL.parse(href)
	if (url === null || !['modrinth.com', 'www.modrinth.com'].includes(url.hostname)) return null
	const [kind, name, ...rest] = url.pathname.split('/').filter((part) => part !== '')
	if (kind === undefined || name === undefined) return null
	if (kind.toLowerCase() === 'user') {
		const [user, projectType] = [decoded(name), decoded(rest[0] ?? '')]
		return rest.length > 1 || user === null || projectType === null
			? null
			: ModrinthLink.User({ user, projectType: projectType || null })
	}
	if (!PROJECT_TYPES.has(kind.toLowerCase())) return null
	const [tab, version] = rest
	const project = { url: url.href, slug: name, page: 'Description', version: null } as const
	if (tab === undefined) return ModrinthLink.Project(project)
	switch (`${tab.toLowerCase()}/${rest.length}`) {
		case 'versions/1':
			return ModrinthLink.Project({ ...project, page: 'Versions' })
		case 'gallery/1':
			return ModrinthLink.Project({ ...project, page: 'Gallery' })
		case 'version/2':
			return ModrinthLink.Project({ ...project, version: version ?? null })
		default:
			return null
	}
}

/** The instance or server the page now shown installs to, which a followed link keeps. */
const targetOf = (route: typeof AppRoute.Type) => {
	switch (route._tag) {
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery':
			return route.search
		case 'Browse':
			return { i: route.search.i, core: route.search.core, from: route.search.from }
		default:
			return {}
	}
}

/** Finds a linked project's id. One Modrinth does not have opens in the browser, and answers null. */
class FindLinkedProject extends Command.Service<FindLinkedProject>()('shell/FindLinkedProject', {
	args: { url: Schema.String, slug: Schema.String },
	success: Schema.NullOr(Schema.String),
	error: Schema.String,
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Modrinth, Opener.Opener]),
			([modrinth, opener]) =>
				({ url, slug }) =>
					modrinth.getProject(slug).pipe(
						Effect.map(({ id }) => id),
						Effect.catchTags({
							ProjectNotFound: () => Effect.as(opener.openUrl(url), null),
						}),
						Effect.mapError(({ message }) => message),
					),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedLink: { link: ModrinthLink },
	FoundProject: { project: LinkedProject, id: Schema.NullOr(Schema.String) },
	Failed: { reason: Schema.String },
})

const TEXTLESS_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range'])

/** Something the webview's own menu is of use for: a text field, a picture, or selected text. */
const keepsNativeMenu = (target: EventTarget | null) => {
	if (!(target instanceof Node)) return false
	if (target instanceof Element) {
		if (target.closest('img, textarea, [contenteditable="true"]') !== null) return true
		const input = target.closest('input')
		if (input !== null && !TEXTLESS_INPUTS.has(input.type)) return true
	}
	const selection = window.getSelection()
	return selection !== null && !selection.isCollapsed && selection.containsNode(target, true)
}

const clicks = Stream.callback<typeof Message.Type>((queue) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const listening = new AbortController()
			const { signal } = listening
			// On the body, so this comes before the document's own handlers of routes and other links.
			const { body } = document
			body.addEventListener(
				'click',
				(event) => {
					const anchor = event.target instanceof Element ? event.target.closest('a') : null
					if (anchor === null || event.defaultPrevented) return
					if (anchor.origin === location.origin) {
						// These would open the App's page in a window of its own.
						if (event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault()
						return
					}
					// A menu's link says it opens the browser.
					const link = anchor.role === 'menuitem' ? null : modrinthLink(anchor.href)
					if (link === null || (link._tag === 'Project' && anchor.target === '_blank')) return
					event.preventDefault()
					Queue.offerUnsafe(queue, Message.ClickedLink({ link }))
				},
				{ signal },
			)
			// A middle click would open a new window, so it counts as a left click.
			body.addEventListener(
				'auxclick',
				(event) => {
					if (event.button !== 1) return
					event.preventDefault()
					event.target?.dispatchEvent(
						new MouseEvent('click', { view: window, bubbles: true, cancelable: true }),
					)
				},
				{ signal },
			)
			// Dev builds keep the webview's menu for its Inspect.
			if (!import.meta.env.DEV)
				body.addEventListener(
					'contextmenu',
					(event) => {
						if (!keepsNativeMenu(event.target)) event.preventDefault()
					},
					{ signal },
				)
			return listening
		}),
		(listening) => Effect.sync(() => listening.abort()),
	),
)

const PageClicksView = Html.component({
	name: 'PageClicks',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({ finding: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ finding: false }),
	update: {
		ClickedLink: ($, { link }) =>
			link._tag === 'User'
				? $.run(
						Router.push(
							AppRoute,
							link.projectType === null
								? { _tag: 'User', params: { user: link.user }, search: {} }
								: {
										_tag: 'UserProjects',
										params: { user: link.user, projectType: link.projectType },
										search: {},
									},
						).pipe(Command.asNoop),
					)
				: $.evolve({ finding: true }).run(
						FindLinkedProject.make({ url: link.url, slug: link.slug }).pipe(
							Command.match({
								onSuccess: (id) => Message.FoundProject({ project: link, id }),
								onFailure: (reason) => Message.Failed({ reason }),
							}),
						),
					),
		FoundProject: ($, { project, id }) => {
			const next = $.evolve({ finding: false })
			if (id === null) return next
			const search = targetOf($.props.route)
			return next.run(
				Router.push(
					AppRoute,
					project.version === null
						? { _tag: project.page, params: { id }, search }
						: { _tag: 'Version', params: { id, version: project.version }, search },
				).pipe(Command.asNoop),
			)
		},
		Failed: ($, { reason }) =>
			$.evolve({ finding: false }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	subscriptions: () => [Subscription.make('clicks', clicks)],
	view: (h, { finding }) => h.div.class('contents').children(PageLoadingBar(h, finding)),
})

/**
 * Clicks the whole App treats alike: links to Modrinth's projects and users open the App's own
 * page, no click opens a second window, and the webview's menu stays away.
 */
export const PageClicks = PageClicksView.pipe(Component.provide(FindLinkedProject.layer))
