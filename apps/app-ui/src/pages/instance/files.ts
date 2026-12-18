import * as Schema from 'effect/Schema'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FileList } from '../../files/FileList.ts'
import { PageLayout } from '../../shell/page-layout.ts'

/** An instance's Files tab, `/instance/:id/files`. */
export const InstanceFilesPage = Html.component({
	name: 'InstanceFilesPage',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
}).make({
	init: () => null,
	update: ($) => $.model,
	head: () => [Head.title('Files')],
	view: (h) =>
		PageLayout(h, {
			main: h.div
				.class('p-6')
				.children(
					FileList(h, { props: { where: { _tag: 'Local' }, instanceId: h.props.instanceId } }),
				),
		}),
})
