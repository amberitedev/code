import { Avatar } from '@amberite/ui/components/base/Avatar'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** The URL that shows a file on this computer in the page. */
export class FileUrl extends Query.Service<FileUrl>()('components/FileUrl', {
	args: { path: Schema.String },
	success: Schema.String,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			FileUrls.FileUrls,
			(urls) =>
				({ path }) =>
					Effect.succeed(urls.url(path)),
		),
	)
}

/**
 * An instance's icon from its file on this computer, or the cube placeholder, tinted by the
 * instance's id, when it has none.
 */
export const InstanceIcon = Html.component({
	name: 'InstanceIcon',
	props: Schema.Struct({
		instanceId: Schema.String,
		name: Schema.String,
		iconPath: Schema.NullOr(Schema.String),
		size: Schema.String,
		class: Schema.optional(Schema.String),
		noShadow: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: {
		url: {
			query: FileUrl,
			args: ({ props }) => (props.iconPath === null ? undefined : { path: props.iconPath }),
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) =>
			Avatar(h, {
				props: {
					src: AsyncResult.isSuccess(h.queries.url) ? h.queries.url.value : null,
					alt: h.props.name,
					size: h.props.size,
					tintBy: h.props.instanceId,
					padTransparentCorners: true,
					...(h.props.noShadow === true ? { noShadow: true } : {}),
					...(h.props.class === undefined ? {} : { class: h.props.class }),
				},
			}),
	})
	.pipe(Component.provide(FileUrl.layer))
