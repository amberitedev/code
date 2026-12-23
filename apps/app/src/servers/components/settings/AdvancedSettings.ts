import { Cores } from '@amberite/client-runtime/core'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { SaveBanner } from '@amberite/ui/components/servers/SaveBanner'
import { Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { memorySlider } from '../../../java/memory-slider.ts'
import { compatibleJava, JAVA_VERSIONS } from '../../javaVersions.ts'
import { answer } from '../../servers.ts'
import { onCore } from '../../onCore.ts'
import {
	CoreMachine,
	PageEvents,
	pageProps,
	savedToast,
	ServerPerformance,
	ServerStartup,
	target,
	targetOf,
	toast,
} from './calls.ts'

const Message = UiSchema.TaggedEnum({
	PickedJava: { java: Schema.Number },
	ToggledAll: {},
	SlidMemory: { memoryMb: Schema.Number },
	ClickedReset: {},
	ClickedSave: {},
	Saved: {},
	Failed: { reason: Schema.String },
})

/** Changes the Java the server runs on and its memory, from its next start. */
class SaveStartup extends Command.Service<SaveStartup>()('servers/SaveStartup', {
	args: {
		...target,
		javaVersion: Schema.NullOr(Schema.Number),
		memoryMb: Schema.NullOr(Schema.Number),
	},
	success: Message,
	invalidates: ({ coreId, serverId }) => [
		ServerStartup.entry({ coreId, serverId }),
		ServerPerformance.entry({ coreId, serverId }),
	],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, javaVersion, memoryMb }) =>
					onCore(cores, coreId, (core) =>
						Effect.gen(function* () {
							if (javaVersion !== null) yield* core.SetStartup({ serverId, javaVersion })
							if (memoryMb !== null) yield* core.SetMemory({ serverId, memoryMb })
						}),
					).pipe(
						answer(
							() => Message.Saved(),
							(reason) => Message.Failed({ reason }),
						),
					),
		),
	)
}

/** The Java a server runs on and the memory it may use. */
export const AdvancedSettings = Html.component({
	name: 'ServerAdvancedSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({
		java: Schema.NullOr(Schema.Number),
		memoryMb: Schema.NullOr(Schema.Number),
		showsAll: Schema.Boolean,
	}),
	message: Message,
	events: PageEvents,
	queries: {
		startup: { query: ServerStartup, args: ({ props }) => targetOf(props) },
		performance: { query: ServerPerformance, args: ({ props }) => targetOf(props) },
		machine: { query: CoreMachine, args: ({ props }) => ({ coreId: props.coreId }) },
	},
})
	.make({
		init: () => ({ java: null, memoryMb: null, showsAll: false }),
		update: {
			PickedJava: ($, { java }) => $.evolve({ java }),
			ToggledAll: ($) => $.evolve({ showsAll: (all) => !all }),
			SlidMemory: ($, { memoryMb }) => $.evolve({ memoryMb }),
			ClickedReset: ($) => $.evolve({ java: null, memoryMb: null }),
			ClickedSave: ($) =>
				$.run(
					SaveStartup.make({
						...targetOf($.props),
						javaVersion: $.model.java,
						memoryMb: $.model.memoryMb,
					}).pipe(Command.afterRefetch('10 seconds')),
				),
			Saved: ($) => $.evolve({ java: null, memoryMb: null }).send(Notifications, savedToast()),
			Failed: ($, { reason }) =>
				$.send(Notifications, toast('error', 'Failed to update server arguments', reason)),
		},
		view: (h, model) => {
			const { startup, performance, machine } = h.queries
			const { server } = h.props
			const savedJava = AsyncResult.isSuccess(startup) ? startup.value.javaVersion : null
			const java = model.java ?? savedJava
			const savedMemory = AsyncResult.isSuccess(performance) ? performance.value.memoryMb : null
			const memory = model.memoryMb ?? savedMemory
			const machineMb = AsyncResult.isSuccess(machine) ? machine.value.memoryMb : null
			const offered = model.showsAll ? JAVA_VERSIONS : compatibleJava(server.gameVersion)
			const shown = java === null || offered.includes(java) ? offered : [java, ...offered]
			const saving = h.isRunning(SaveStartup)
			const label = (text: string) =>
				h.span.class('text-lg font-semibold text-contrast').children(text)
			return h.div.class('flex flex-1 flex-col').children(
				h.div.class('flex flex-col gap-6').children(
					AsyncResult.isFailure(startup)
						? h.p
								.class('m-0 text-red')
								.children("Couldn't load startup settings. Check that your Core is running.")
						: h.div.class('flex flex-col gap-2.5').children(
								label('Java version'),
								h.div.class('max-w-xs').children(
									SearchableCombobox(h, {
										key: 'java-version',
										props: {
											options: shown.map((version) => ({
												value: String(version),
												label: `Java ${version}`,
											})),
											value: java === null ? null : String(java),
											placeholder: 'Java Version',
											searchPlaceholder: 'Search...',
											emptyLabel: 'No results found',
											footer: {
												label: model.showsAll ? 'Hide extra versions' : 'Show all versions',
												on: model.showsAll,
											},
										},
										onEmit: {
											Selected: ({ value }) => Message.PickedJava({ java: Number(value) }),
											FooterClicked: () => Message.ToggledAll(),
										},
									}),
								),
								h.span.children('The Java version your server runs on.'),
							),
					memory !== null &&
						machineMb !== null &&
						h.div.class('flex flex-col gap-2.5').children(
							label('Memory allocation'),
							memorySlider(h, {
								systemKiB: machineMb * 1024,
								value: memory,
								label: 'Memory allocation',
								onInput: (memoryMb) => Message.SlidMemory({ memoryMb }),
								onChange: (memoryMb) => Message.SlidMemory({ memoryMb }),
							}),
							h.span.children('The most memory your server may use, from its next start.'),
						),
				),
				(java !== savedJava || memory !== savedMemory || saving) &&
					SaveBanner(h, {
						saving,
						onReset: Message.ClickedReset(),
						onSave: Message.ClickedSave(),
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerStartup.layer,
				ServerPerformance.layer,
				CoreMachine.layer,
				SaveStartup.layer,
			),
		),
	)
