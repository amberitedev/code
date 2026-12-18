import * as Schema from 'effect/Schema'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ContentList } from '../../content/components/ContentList.ts'
import { PageLayout } from '../../shell/page-layout.ts'

/** An instance's content tab, `/instance/:id` and `/instance/:id/projects/:type`. */
export const InstanceContentPage = Html.component({
	name: 'InstanceContentPage',
	props: Schema.Struct({ instanceId: Schema.String, projectType: Schema.optional(Schema.String) }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
}).make({
	init: () => null,
	update: ($) => $.model,
	head: () => [Head.title('Content')],
	view: (h) =>
		PageLayout(h, {
			main: h.div.class('p-6').children(
				ContentList(h, {
					props: {
						where: { _tag: 'Local' },
						instanceId: h.props.instanceId,
						...(h.props.projectType === undefined ? {} : { projectType: h.props.projectType }),
					},
				}),
			),
		}),
})
