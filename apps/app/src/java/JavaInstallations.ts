import { JavaVersion } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsCard } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { JAVA_MAJOR_VERSIONS, JavaVersions, SetJavaVersion } from './java.ts'
import { JavaSelector } from './JavaSelector.ts'

export const javaInstallationMessages = defineMessages({
	title: {
		id: 'app.settings.tabs.java-installations',
		defaultMessage: 'Java installations',
	},
	location: {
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

/** A card with the Java the App launches each major version with, one selector per version. */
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
						title: $.reads.intl.formatMessage(javaInstallationMessages.setFailed),
						text: reason,
					},
				}),
			),
	},
	view: (h) => {
		const intl = h.reads.intl
		const { versions } = h.queries
		const chosen = AsyncResult.isSuccess(versions) ? versions.value : []
		return SettingsCard(h, {
			title: intl.formatMessage(javaInstallationMessages.title),
			children: JAVA_MAJOR_VERSIONS.map((version) =>
				h.div
					.key(`java-${version}`)
					.attr('data-setting', `java-${version}`)
					.class('px-4 py-3.5')
					.children(
						JavaSelector(h, {
							key: `java-selector-${version}`,
							props: {
								title: intl.formatMessage(javaInstallationMessages.location, { version }),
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
		})
	},
})

export const JavaInstallations = JavaInstallationsView.pipe(
	Component.provide(Layer.mergeAll(JavaVersions.layer, SetJavaVersion.layer)),
)
