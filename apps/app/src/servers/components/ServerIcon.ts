import { coreKeys } from '@amberite/client-runtime/core'
import { Server } from '@amberite/contracts/core'
import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { onEngine } from '../../content/engineCall.ts'
import { drawnIcon } from '../../playing/components/DrawnIcon.ts'

/** A server's own icon picture as a URL the page can show, while the icon's hash stays the same. */
class ServerIconImage extends Query.Service<ServerIconImage>()('servers/ServerIconImage', {
	args: {
		coreId: Schema.String,
		coreName: Schema.String,
		serverId: Schema.String,
		hash: Schema.String,
	},
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: Schema.String,
	error: Schema.String,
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
				Effect.mapError((error) => error.message),
			),
		),
	)
}

const sizeClasses = {
	'20px': 'size-5 rounded-md',
	'64px': 'size-16 rounded-2xl shadow-sm',
	/** As large as `64px`, with the corners a page's header gives it. */
	header: 'size-16 rounded-xl',
	'112px': 'size-28 rounded-xl',
	fill: 'size-full',
}

/** The server's icon: the editor's drawing, else its picture, else Minecraft's default. */
export const ServerIcon = Html.component({
	name: 'ServerIcon',
	props: Schema.Struct({
		coreId: Schema.String,
		coreName: Schema.String,
		serverId: Schema.String,
		icon: Server.fields.icon,
		/** `fill` takes the whole of a frame that has its own edge and corners. */
		size: Schema.optional(Schema.Literals(['20px', '64px', 'header', '112px', 'fill'])),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: {
		image: {
			query: ServerIconImage,
			args: ({ props: { icon, ...server } }) =>
				icon === null || icon.config !== null ? undefined : { ...server, hash: icon.hash },
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) => {
			const { image } = h.queries
			return h.div
				.class(
					'relative flex shrink-0 overflow-hidden bg-button-bg',
					h.props.size !== 'fill' && 'border-[1px] border-solid border-button-border',
					sizeClasses[h.props.size ?? '64px'],
				)
				.children(
					drawnIcon(h, h.props.icon?.config ?? null, 'Server Icon') ??
						h.img
							.attr('src', AsyncResult.isSuccess(image) ? image.value : MinecraftServerIcon)
							.attr('alt', 'Server Icon')
							.class('h-full w-full select-none object-fill'),
				)
		},
	})
	.pipe(Component.provide(ServerIconImage.layer))
