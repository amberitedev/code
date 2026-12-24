import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ContentList } from '../../content/components/ContentList.ts'
import { InstanceSettings, OpenedInstanceSettings } from '../../playing/openInstanceSettings.ts'

/** The Content tab, whose modpack card opens the page's own settings on Installation. */
export const InstanceContentTab = Html.component({
	name: 'InstanceContentTab',
	props: Schema.Struct({
		instanceId: Schema.String,
		projectType: Schema.optional(Schema.String),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({ OpenedInstallation: {} }),
	reads: { settings: InstanceSettings },
}).make({
	init: () => null,
	update: {
		OpenedInstallation: ($) =>
			$.send(InstanceSettings, OpenedInstanceSettings({ section: 'installation' })),
	},
	view: (h) =>
		ContentList(h, {
			props: { where: { _tag: 'Local' }, ...h.props },
			onEmit: { OpenedInstallation: () => ({ _tag: 'OpenedInstallation' as const }) },
		}),
})
