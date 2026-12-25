import { Cores } from '@amberite/client-runtime/core'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { SaveBanner } from '@amberite/ui/components/servers/SaveBanner'
import { Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../../causeMessage.ts'
import { compatibleJava, JAVA_VERSIONS } from '../../javaVersions.ts'
import { answer } from '../../servers.ts'
import { onCore } from '../../onCore.ts'
import {
	PageEvents,
	pageProps,
	savedToast,
	ServerStartup,
	target,
	targetOf,
	toast,
} from './calls.ts'

const Message = UiSchema.TaggedEnum({
	PickedJava: { java: Schema.Number },
	ToggledAll: {},
	ClickedReset: {},
	ClickedSave: {},
	Saved: {},
	Failed: {},
})

/** Changes the Java the server runs on, from its next start. */
class SaveStartup extends Command.Service<SaveStartup>()('servers/SaveStartup', {
	args: { ...target, javaVersion: Schema.Number },
	success: Message,
	invalidates: ({ coreId, serverId }) => [ServerStartup.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, javaVersion }) =>
					onCore(cores, coreId, (core) => core.SetStartup({ serverId, javaVersion })).pipe(
						answer(
							() => Message.Saved(),
							() => Message.Failed(),
						),
					),
		),
	)
}

/** The Java a server runs on. */
export const AdvancedSettings = Html.component({
	name: 'ServerAdvancedSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({ java: Schema.NullOr(Schema.Number), showsAll: Schema.Boolean }),
	message: Message,
	events: PageEvents,
	queries: { startup: { query: ServerStartup, args: ({ props }) => targetOf(props) } },
})
	.make({
		init: () => ({ java: null, showsAll: false }),
		update: {
			PickedJava: ($, { java }) => $.evolve({ java }),
			ToggledAll: ($) => $.evolve({ showsAll: (all) => !all }),
			ClickedReset: ($) => $.evolve({ java: null }),
			ClickedSave: ($) =>
				$.model.java === null
					? $.model
					: $.run(
							SaveStartup.make({ ...targetOf($.props), javaVersion: $.model.java }).pipe(
								Command.afterRefetch('10 seconds'),
							),
						),
			Saved: ($) => $.evolve({ java: null }).send(Notifications, savedToast()),
			Failed: ($) =>
				$.send(
					Notifications,
					toast('error', 'Failed to update server arguments', 'Please try again later.'),
				),
		},
		view: (h, model) => {
			const { startup } = h.queries
			const { server } = h.props
			const saved = AsyncResult.isSuccess(startup) ? startup.value.javaVersion : null
			const java = model.java ?? saved
			const offered = model.showsAll ? JAVA_VERSIONS : compatibleJava(server.gameVersion)
			const shown = java === null || offered.includes(java) ? offered : [java, ...offered]
			const saving = h.isRunning(SaveStartup)
			return h.div.class('flex flex-1 flex-col').children(
				h.div.class('flex flex-col gap-6').children(
					AsyncResult.isFailure(startup) &&
						h.p
							.class('m-0 text-red')
							.children(`Couldn't load startup settings: ${causeMessage(startup.cause)}`),
					h.div.class('flex flex-col gap-2.5').children(
						h.span.class('text-lg font-semibold text-contrast').children('Java version'),
						h.div.class('max-w-xs').children(
							Combobox(h, {
								key: 'java-version',
								label: 'Java version',
								options: shown.map((version) => ({ value: version, label: `Java ${version}` })),
								value: java ?? 0,
								placeholder: 'Java Version',
								disabled: !AsyncResult.isSuccess(startup),
								onSelect: (version) => Message.PickedJava({ java: version }),
								footer: {
									label: model.showsAll ? 'Hide extra versions' : 'Show all versions',
									on: model.showsAll,
									onClick: Message.ToggledAll(),
								},
							}),
						),
						h.span.children('The Java version your server runs on.'),
					),
				),
				(java !== saved || saving) &&
					SaveBanner(h, {
						saving,
						onReset: Message.ClickedReset(),
						onSave: Message.ClickedSave(),
					}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerStartup.layer, SaveStartup.layer)))
