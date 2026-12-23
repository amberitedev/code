import { ShareUpdatePreview } from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	update: { id: 'sharing.tab.update', defaultMessage: 'Update' },
})

const Message = UiSchema.TaggedEnum({ Clicked: {} })

const UpdateButtonEvents = UiSchema.TaggedEnum({ Clicked: {} })

/** The Update button, shown while the share has a version the instance lacks. An owner's lacks one pushed from another computer. */
const UpdateButtonNoDeps = Html.component({
	name: 'UpdateButton',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({}),
	message: Message,
	events: UpdateButtonEvents,
	reads: { intl: I18n },
	queries: {
		preview: {
			query: ShareUpdatePreview,
			args: ({ props }) => ({ instanceId: props.instanceId }),
		},
	},
}).make({
	init: () => ({}),
	update: { Clicked: ($) => $.emit(UpdateButtonEvents.Clicked()) },
	view: (h) => {
		const preview = h.queries.preview
		return h.div
			.class('contents')
			.children(
				AsyncResult.isSuccess(preview) &&
					preview.value?.updateAvailable === true &&
					Button(h, { type: 'colored', color: 'brand' })
						.on('click', Message.Clicked())
						.children(DownloadIcon(h), h.reads.intl.formatMessage(messages.update)),
			)
	},
})

export const UpdateButton = UpdateButtonNoDeps.pipe(Component.provide(ShareUpdatePreview.layer))
