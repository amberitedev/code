import { GetUser, GetUserProjects } from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { I18n } from '@amberite/ui/providers/i18n'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { PageLayout } from '../shell/page-layout.ts'

const messages = defineMessages({
	all: { id: 'user.tab.all', defaultMessage: 'All' },
	notFound: { id: 'profile.error.not-found', defaultMessage: 'User not found' },
	loadFailed: {
		id: 'profile.error.load-description',
		defaultMessage: 'The user profile could not be loaded.',
	},
	noProjects: { id: 'user.no-projects', defaultMessage: 'This user has no projects yet.' },
	downloads: { id: 'user.downloads', defaultMessage: '{count} downloads' },
})

const compact = (count: number) =>
	new Intl.NumberFormat(undefined, { notation: 'compact' }).format(count)

const Message = UiSchema.TaggedEnum({ ClickedRetry: {}, Retried: {} })

/** Asks for the user and their projects again. */
class RetryUser extends Command.Service<RetryUser>()('user/RetryUser', {
	args: { id: Schema.String },
	success: Message,
	invalidates: ({ id }) => [GetUser.entry({ id }), GetUserProjects.entry({ id })],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Retried())))
}

/** A Modrinth user, `/user/:user`, and their projects, narrowed by `/user/:user/:projectType`. */
export const UserPage = Html.component({
	name: 'UserPage',
	props: Schema.Struct({ user: Schema.String, projectType: Schema.optional(Schema.String) }),
	model: Schema.Struct({}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		user: { query: GetUser, args: ({ props }) => ({ id: props.user }) },
		projects: { query: GetUserProjects, args: ({ props }) => ({ id: props.user }) },
	},
})
	.make({
		init: () => ({}),
		update: {
			ClickedRetry: ($) => $.run(RetryUser.make({ id: $.props.user })),
			Retried: ($) => $.model,
		},
		head: ({ props }) => [Head.title(props.user)],
		view: (h) => {
			const intl = h.reads.intl
			return AsyncResult.match(h.queries.user, {
				onInitial: () => PageLayout(h, { main: h.div, loading: true }),
				onFailure: () =>
					PageLayout(h, {
						main: h.div.class('w-full p-2').children(
							h.div.class('flex min-h-[24rem] items-center justify-center p-6').children(
								EmptyState(h, {
									type: 'error',
									heading: intl.formatMessage(messages.notFound),
									description: intl.formatMessage(messages.loadFailed),
									actions: [
										Button(h, { type: 'colored', color: 'brand' })
											.on('click', Message.ClickedRetry())
											.children(intl.formatMessage(commonMessages.retryButton)),
									],
								}),
							),
						),
					}),
				onSuccess: ({ value: user }) => {
					const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
					const types = [...new Set(projects.map((project) => project.projectType))]
					const shown = projects
						.filter(
							(project) =>
								h.props.projectType === undefined || project.projectType === h.props.projectType,
						)
						.toSorted((a, b) => b.downloads - a.downloads)
					const downloads = projects.reduce((sum, project) => sum + project.downloads, 0)
					return PageLayout(h, {
						main: h.div.class('flex flex-col gap-4 p-6').children(
							h.div.class('flex items-center gap-4').children(
								Avatar(h, {
									key: 'avatar',
									props: {
										src: user.avatarUrl ?? null,
										alt: user.username,
										size: '6rem',
										circle: true,
									},
								}),
								h.div
									.class('flex flex-col gap-1')
									.children(
										h.h1.class('m-0 text-3xl font-extrabold text-contrast').children(user.username),
										(user.bio ?? '') !== '' &&
											h.p.class('m-0 text-secondary').children(user.bio ?? ''),
										h.span
											.class('flex items-center gap-1 text-secondary tabular-nums')
											.children(
												DownloadIcon(h).class('size-4'),
												intl.formatMessage(messages.downloads, { count: compact(downloads) }),
											),
									),
							),
							types.length > 1 &&
								h.nav.class('flex flex-wrap gap-1').children(
									[undefined, ...types].map((type) =>
										h.a
											.key(type ?? 'all')
											.attr(
												'href',
												type === undefined
													? AppRoute.User.href({ params: { user: h.props.user } })
													: AppRoute.UserProjects.href({
															params: { user: h.props.user, projectType: type },
														}),
											)
											.class(
												'rounded-full px-4 py-2 font-semibold capitalize no-underline',
												h.props.projectType === type
													? 'bg-brand-highlight text-brand'
													: 'text-primary hover:bg-button-bg',
											)
											.children(type ?? intl.formatMessage(messages.all)),
									),
								),
							AsyncResult.isSuccess(h.queries.projects) && shown.length === 0
								? EmptyState(h, {
										type: 'empty-inbox',
										heading: intl.formatMessage(messages.noProjects),
									})
								: h.div
										.class('grid grid-cols-[repeat(auto-fill,minmax(22rem,1fr))] gap-3')
										.children(
											shown.map((project) =>
												h.a
													.key(project.id)
													.attr(
														'href',
														AppRoute.Description.href({ params: { id: project.id }, search: {} }),
													)
													.class(
														'flex gap-3 rounded-2xl bg-bg-raised p-4 text-primary no-underline hover:brightness-110',
													)
													.children(
														Avatar(h, {
															key: `icon:${project.id}`,
															props: {
																src: project.iconUrl ?? null,
																alt: project.title,
																size: '4rem',
																tintBy: project.id,
															},
														}),
														h.div
															.class('flex min-w-0 flex-col gap-1')
															.children(
																h.span
																	.class('truncate text-lg font-semibold text-contrast')
																	.children(project.title),
																h.p
																	.class('m-0 line-clamp-2 text-secondary')
																	.children(project.description),
																h.div
																	.class(
																		'flex items-center gap-3 text-sm text-secondary tabular-nums',
																	)
																	.children(
																		h.span
																			.class('flex items-center gap-1')
																			.children(
																				DownloadIcon(h).class('size-4'),
																				compact(project.downloads),
																			),
																		h.span
																			.class('flex items-center gap-1')
																			.children(
																				HeartIcon(h).class('size-4'),
																				compact(project.followers),
																			),
																	),
															),
													),
											),
										),
						),
					})
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(GetUser.layer, GetUserProjects.layer, RetryUser.layer)))
