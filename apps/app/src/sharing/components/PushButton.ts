import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { CoreServers } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { offlineChanges } from '../../shell/offline.ts'
import { coresOf, linkedServers } from '../linked-servers.ts'
import { Pushes, RequestedPush } from '../pushes.ts'

const messages = defineMessages({
	pushUpdate: {
		id: 'app.instance.admonitions.shared-instance.publish-button',
		defaultMessage: 'Push update',
	},
	pushing: {
		id: 'app.instance.admonitions.shared-instance.publishing-button',
		defaultMessage: 'Pushing...',
	},
	reviewing: {
		id: 'app.instance.admonitions.shared-instance.reviewing-button',
		defaultMessage: 'Reviewing...',
	},
})

const Message = UiSchema.TaggedEnum({
	Clicked: {},
	ChangedOffline: { offline: Schema.Boolean },
})

/**
 * An instance's "Push update" button, which opens the review of a push to its friends and servers
 * alike. It shows nothing for an instance with neither.
 */
const PushButtonNoDeps = Html.component({
	name: 'PushButton',
	props: Schema.Struct({
		instanceId: Schema.String,
		instanceName: Schema.String,
		/** The instance's share is the user's own. */
		owner: Schema.Boolean,
		disabled: Schema.optional(Schema.Boolean),
		/** Filled, for a banner that asks for the push. */
		primary: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ offline: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n, pushes: Pushes },
	queries: {
		cores: { query: AccountCores, args: ({ props }) => (props.owner ? undefined : {}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
}).make({
	init: () => ({ offline: false }),
	subscriptions: () => [
		Subscription.make('network', null, () =>
			offlineChanges((offline) => Message.ChangedOffline({ offline })),
		),
	],
	update: {
		ChangedOffline: ($, { offline }) => $.evolve({ offline }),
		Clicked: ($) =>
			$.send(
				Pushes,
				RequestedPush({ instanceId: $.props.instanceId, instanceName: $.props.instanceName }),
			),
	},
	view: (h, { offline }) => {
		const { instanceId, owner, disabled = false, primary = false } = h.props
		const push = h.reads.pushes.ongoing.find((each) => each.instanceId === instanceId)
		const shown = owner || linkedServers(instanceId, h.queries.cores, h.queries.servers).length > 0
		return h.div.class('contents').children(
			shown &&
				Button(h, {
					type: primary ? 'colored' : 'outlined',
					color: primary ? 'blue' : undefined,
					size: 'lg',
					disabled: disabled || offline || push !== undefined,
				})
					.class('shrink-0')
					.on('click', Message.Clicked())
					.children(
						(push === undefined ? UploadIcon : SpinnerIcon)(h).attr('aria-hidden', 'true'),
						h.reads.intl.formatMessage(
							push === undefined
								? messages.pushUpdate
								: push.pushing
									? messages.pushing
									: messages.reviewing,
						),
					),
		)
	},
})

export const PushButton = PushButtonNoDeps.pipe(
	Component.provide(Layer.mergeAll(AccountCores.layer, CoreServers.layer)),
)
