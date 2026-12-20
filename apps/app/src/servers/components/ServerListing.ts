import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { Server } from '@amberite/contracts/core'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { getIconSymbolAsset } from '@amberite/ui/components/base/icon-editor-modal/editor-catalog'
import { iconBackgroundStyle } from '@amberite/ui/components/base/icon-editor-modal/generated-icon'
import { Separator } from '@amberite/ui/components/servers/labels/Separator'
import { TagIcon } from '@amberite/ui/components/base/TagIcon'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import GameIcon from '@modrinth/assets/icons/game.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { onEngine } from '../../content/engineCall.ts'
import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	newLabel: { id: 'servers.listing.new-label', defaultMessage: 'New' },
	serverIconAlt: { id: 'servers.listing.server-icon-alt', defaultMessage: 'Server icon' },
	usingProjectLabel: {
		id: 'servers.listing.using-project-label',
		defaultMessage: 'Using {projectTitle}',
	},
})

/** A server's own icon picture as a URL the page can show, while the icon's hash stays the same. */
class ServerIconImage extends Query.Service<ServerIconImage>()('servers/ServerIconImage', {
	args: {
		coreId: Schema.String,
		coreName: Schema.String,
		serverId: Schema.String,
		hash: Schema.String,
	},
	success: Schema.String,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ coreId, coreName, serverId }) =>
			onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
				engine.GetInstanceIcon({ instanceId: serverId }),
			).pipe(
				Effect.map((bytes) =>
					URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' })),
				),
				Effect.orDie,
			),
		),
	)
}

/** The server's icon: the editor's drawing, else its picture, else Minecraft's default. */
const icon = <M>(h: Html.H<M>, server: Server, image: string | null) => {
	const config = server.icon?.config ?? null
	const symbol = config === null ? undefined : getIconSymbolAsset(config.symbol)
	return h.div
		.class(
			'relative flex size-16 shrink-0 overflow-hidden rounded-2xl border-[1px] border-solid border-button-border bg-button-bg shadow-sm',
		)
		.children(
			config !== null && symbol !== undefined
				? h.div
						.class('size-full overflow-hidden')
						.style(iconBackgroundStyle(config.background))
						.children(
							h.img
								.attr('src', symbol)
								.attr('alt', 'Server Icon')
								.attr('draggable', 'false')
								.class('size-full select-none object-cover'),
						)
				: h.img
						.attr('src', image ?? MinecraftServerIcon)
						.attr('alt', 'Server Icon')
						.class('h-full w-full select-none object-fill'),
		)
}

/**
 * One server of the list, as the old App's `ServerListing` drew it: icon, name, the pack it uses
 * and what it runs. The whole row opens the server.
 */
export const ServerListing = Html.component({
	name: 'ServerListing',
	props: Schema.Struct({ coreId: Schema.String, coreName: Schema.String, server: Server }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
	queries: {
		project: {
			query: GetProject,
			args: ({ props }) =>
				props.server.upstream === null ? undefined : { id: props.server.upstream.projectId },
		},
		image: {
			query: ServerIconImage,
			args: ({ props }) =>
				props.server.icon === null || props.server.icon.config !== null
					? undefined
					: {
							coreId: props.coreId,
							coreName: props.coreName,
							serverId: props.server.serverId,
							hash: props.server.icon.hash,
						},
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) => {
			const intl = h.reads.intl
			const { server } = h.props
			const configuring = server.needsSetup
			const project = AsyncResult.isSuccess(h.queries.project) ? h.queries.project.value : null
			const image = AsyncResult.isSuccess(h.queries.image) ? h.queries.image.value : null
			const loader = server.loader
			return h.a
				.attr('href', AppRoute.ServerManageOverview.href({ params: { id: server.serverId } }))
				.class(
					'block text-primary no-underline transition-all hover:brightness-[1.2] active:scale-[0.985]',
				)
				.children(
					h.div
						.attr('data-pyro-server-listing', '')
						.class(
							'flex flex-row items-center overflow-x-hidden rounded-2xl border-[1px] border-solid border-surface-4 bg-bg-raised p-4 transition-all duration-150',
						)
						.children(
							icon(h, server, image),
							h.div.class('ml-4 flex flex-col gap-1.5').children(
								h.div
									.class('flex flex-row items-center gap-2.5')
									.children(
										h.h2.class('m-0 text-xl font-bold text-contrast').children(server.name),
										configuring &&
											h.div
												.class(
													'flex h-[28px] min-w-0 items-center gap-2 truncate rounded-full border border-solid border-transparent bg-brand-highlight px-2.5 text-sm font-medium text-brand',
												)
												.children(
													SparklesIcon(h).class('size-5 shrink-0 font-semibold'),
													intl.formatMessage(messages.newLabel),
												),
									),
								project !== null &&
									h.div.class('m-0 flex flex-row items-center gap-2 text-sm font-medium').children(
										Avatar(h, {
											key: 'project',
											props: {
												src: project.iconUrl ?? null,
												alt: intl.formatMessage(messages.serverIconAlt),
												size: '20px',
												noShadow: true,
											},
										}),
										intl.formatMessage(messages.usingProjectLabel, {
											projectTitle: project.title,
										}),
									),
								!configuring &&
									h.div
										.class(
											'flex w-full flex-row flex-wrap items-center gap-2 text-primary *:hidden sm:flex-row sm:*:flex',
										)
										.children(
											h.div
												.class('min-w-0 flex-none flex-row items-center gap-1.5 first:flex!')
												.children(
													GameIcon(h).attr('aria-hidden', 'true'),
													h.div
														.class(
															'pointer-events-none flex min-w-0 flex-row items-center gap-1 truncate text-sm font-medium',
														)
														.children(
															'Minecraft',
															server.gameVersion !== null && h.span.children(server.gameVersion),
														),
												),
											loader !== null &&
												h.div
													.class('flex min-w-0 flex-row items-center gap-2 truncate')
													.children(
														Separator(h),
														h.div
															.class('flex flex-row items-center gap-1.5')
															.children(
																TagIcon(h, { tag: loader, enforceType: 'loader' }),
																h.div
																	.class('pointer-events-none min-w-0 text-sm font-medium')
																	.children(
																		h.span.children(
																			loader,
																			server.loaderVersion !== null &&
																				h.span.children(` ${server.loaderVersion}`),
																		),
																	),
															),
													),
										),
							),
						),
				)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerIconImage.layer, GetProject.layer)))
