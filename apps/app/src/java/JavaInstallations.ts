import { JavaVersion } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { JAVA_MAJOR_VERSIONS, JavaVersions, SetJavaVersion } from './java.ts'
import { JavaSelector } from './JavaSelector.ts'

const messages = defineMessages({
	javaLocation: {
		id: 'app.settings.java-installations.location.title',
		defaultMessage: 'Java {version, number} location',
	},
	setFailed: {
		id: 'app.settings.java-installations.set-failed',
		defaultMessage: 'Could not choose this Java',
	},
})

const Message = UiSchema.TaggedEnum({
	Picked: { java: JavaVersion },
	Saved: {},
	Failed: { reason: Schema.String },
})

/** The Java the App launches each major version with, one selector per version. */
const JavaInstallationsView = Html.component({
	name: 'JavaInstallations',
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
	queries: { versions: { query: JavaVersions, args: () => ({}) } },
}).make({
	init: () => null,
	update: {
		Picked: ($, { java }) =>
			$.run(
				SetJavaVersion.make({ java }).pipe(
					Command.match({
						onSuccess: () => Message.Saved(),
						onFailure: ({ reason }) => Message.Failed({ reason }),
					}),
				),
			),
		Saved: ($) => $.model,
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						type: 'error',
						title: $.reads.intl.formatMessage(messages.setFailed),
						text: reason,
					},
				}),
			),
	},
	view: (h) => {
		const intl = h.reads.intl
		const { versions } = h.queries
		if (AsyncResult.isFailure(versions))
			return h.p.attr('role', 'alert').class('m-0 text-red').children(causeMessage(versions.cause))
		const chosen = AsyncResult.isSuccess(versions) ? versions.value : []
		return h.div.class('flex flex-col gap-4').children(
			JAVA_MAJOR_VERSIONS.map((version) =>
				h.div
					.key(`java-${version}`)
					.class('flex flex-col gap-2.5')
					.children(
						h.h3
							.class('m-0 text-lg font-semibold text-contrast')
							.children(intl.formatMessage(messages.javaLocation, { version })),
						JavaSelector(h, {
							key: `java-selector-${version}`,
							props: {
								path: chosen.find((java) => java.parsedVersion === version)?.path ?? '',
								version,
							},
							onEmit: {
								Selected: ({ java }) => Message.Picked({ java }),
								// The engine keeps no way to forget a version's Java.
								Cleared: () => undefined,
							},
						}),
					),
			),
		)
	},
})

export const JavaInstallations = JavaInstallationsView.pipe(
	Component.provide(Layer.mergeAll(JavaVersions.layer, SetJavaVersion.layer)),
)
