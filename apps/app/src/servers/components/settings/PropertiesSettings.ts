import { KnownProperties } from '@amberite/contracts/core'
import { Cores } from '@amberite/client-runtime/core'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { AutoLink } from '@amberite/ui/components/base/AutoLink'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { SaveBanner } from '@amberite/ui/components/servers/SaveBanner'
import { Notifications } from '@amberite/ui/providers/notifications'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../../routes.ts'
import {
	GAMEMODES,
	gamemodeOf,
	gamemodeProperties,
	matchesProperty,
	propertiesPatch,
	type PropertyKey,
	propertyName,
	savedProperties,
} from '../../properties.ts'
import { answer } from '../../servers.ts'
import { onCore } from '../../onCore.ts'
import { PageEvents, pageProps, ServerProperties, target, targetOf, toast } from './calls.ts'

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const

const ADVANCED_GROUPS = [
	{
		label: 'Performance',
		properties: [
			{ key: 'viewDistance', type: 'number' },
			{ key: 'simulationDistance', type: 'number' },
			{ key: 'syncChunkWrites', type: 'toggle' },
			{ key: 'maxTickTime', type: 'number' },
			{ key: 'playerIdleTimeout', type: 'number' },
			{ key: 'pauseWhenEmptySeconds', type: 'number' },
		],
	},
	{
		label: 'Resource Pack',
		properties: [
			{ key: 'resourcePack', type: 'text' },
			{ key: 'resourcePackId', type: 'text' },
			{ key: 'resourcePackSha1', type: 'text' },
			{ key: 'requireResourcePack', type: 'toggle' },
		],
	},
] as const

const DEFAULT_SPAWN_PROTECTION = '16'

const LINK = 'text-blue hover:underline focus-visible:underline'

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

const SavePower = Schema.NullOr(Schema.Literals(['start', 'restart']))

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Changed: { changes: Schema.Record(Schema.String, Schema.String) },
	PowerChanged: {},
	ClickedFiles: {},
	ClickedReset: {},
	ClickedSave: { power: SavePower },
	Saved: {},
	Failed: { reason: Schema.String },
	Refreshed: {},
})
type Message = typeof Message.Type

/**
 * Writes the changed properties, then starts or restarts the server with them when asked. The
 * whitelist has a call of its own, which a running server follows at once.
 */
class SaveProperties extends Command.Service<SaveProperties>()('servers/SaveProperties', {
	args: {
		...target,
		known: KnownProperties,
		custom: Schema.Record(Schema.String, Schema.String),
		power: SavePower,
	},
	success: Message,
	invalidates: ({ coreId, serverId }) => [ServerProperties.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, known, custom, power }) =>
					onCore(cores, coreId, (core) =>
						Effect.gen(function* () {
							const { whiteList, ...rest } = known
							const others = { ...rest, whiteList: null }
							// First, as the game can refuse it: then nothing is saved.
							if (whiteList !== null)
								yield* core.SetWhitelist({ serverId, on: whiteList === 'true' })
							if (Object.values({ ...others, ...custom }).some((value) => value !== null))
								yield* core.SetProperties({ serverId, known: others, custom })
							if (power !== null) yield* core.SetPower({ serverId, action: power })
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

/** Reads the file again: Minecraft writes it as the server starts. */
class RefreshProperties extends Command.Service<RefreshProperties>()('servers/RefreshProperties', {
	args: target,
	success: Message,
	invalidates: (server) => [ServerProperties.entry(server)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Refreshed())))
}

/** The server's `server.properties`: what most people change, then the rest worth a field. */
export const PropertiesSettings = Html.component({
	name: 'ServerPropertiesSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({
		search: Schema.String,
		changes: Schema.Record(Schema.String, Schema.String),
	}),
	message: Message,
	events: PageEvents,
	queries: { properties: { query: ServerProperties, args: ({ props }) => targetOf(props) } },
})
	.make({
		init: () => ({ search: '', changes: {} }),
		subscriptions: ({ props }) => [
			Subscription.make('power', props.server.power, () => Stream.make(Message.PowerChanged())),
		],
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Changed: ($, { changes }) => $.evolve({ changes: { ...$.model.changes, ...changes } }),
			PowerChanged: ($) => $.run(RefreshProperties.make(targetOf($.props))),
			ClickedFiles: ($) => $.emit(PageEvents.Closed()),
			ClickedReset: ($) => $.evolve({ changes: {} }),
			ClickedSave: ($, { power }) => {
				const { properties } = $.queries
				const patch = AsyncResult.isSuccess(properties)
					? propertiesPatch(savedProperties(properties.value), $.model.changes)
					: null
				return patch === null
					? $.model
					: $.run(
							SaveProperties.make({ ...targetOf($.props), ...patch, power }).pipe(
								Command.afterRefetch('10 seconds'),
							),
						)
			},
			Saved: ($) =>
				$.evolve({ changes: {} }).send(
					Notifications,
					toast(
						'success',
						'Server properties updated',
						'Your server properties were successfully changed.',
					),
				),
			Failed: ($, { reason }) =>
				$.send(Notifications, toast('error', 'Failed to update server properties', reason)),
			Refreshed: ($) => $.model,
		},
		view: (h, model) => {
			const { properties } = h.queries
			const { server } = h.props
			if (!AsyncResult.isSuccess(properties))
				return h.div
					.class('flex flex-1 items-center justify-center text-secondary')
					.children(
						AsyncResult.isFailure(properties)
							? "Couldn't load this server's properties. Try again later."
							: LoadingIndicator(h),
					)
			const saved = savedProperties(properties.value)
			const live = { ...saved, ...model.changes }
			const value = (key: PropertyKey) => live[key]
			const change = (changes: Partial<Record<PropertyKey, string>>) => Message.Changed({ changes })
			const searching = model.search.trim() !== ''
			const visible = (key: PropertyKey) =>
				searching
					? value(key) !== undefined && matchesProperty(model.search, key, value(key) ?? '')
					: true
			const gamemode = gamemodeOf(live)
			const spawnProtection = value('spawnProtection')
			const savedProtection = saved['spawnProtection']
			const saving = h.isRunning(SaveProperties)
			const stopped =
				server.power === 'stopped' || server.power === 'crashed' || server.power === 'killed'
			const files = AppRoute.ServerManageFiles.href({
				params: { id: server.serverId },
				search: { editing: 'server.properties' },
			})
			const filesTab = () =>
				AutoLink(h, { to: files, linkClass: LINK })
					.on('click', Message.ClickedFiles())
					.children('Files tab')

			const field = <R = never>(
				key: PropertyKey,
				label: string,
				control: View.Content<Message, R>,
			) =>
				visible(key) &&
				h.div
					.key(key)
					.class('my-1 flex flex-col gap-2.5')
					.children(h.span.class('font-semibold text-contrast').children(label), control)
			const switchRow = (
				key: PropertyKey,
				label: string,
				on = value(key) === 'true',
				changed = (on: boolean): Partial<Record<PropertyKey, string>> => ({ [key]: String(on) }),
			) =>
				visible(key) &&
				h.div
					.key(key)
					.class('flex h-10 flex-row items-center justify-between gap-4')
					.children(
						h.span.class('font-semibold text-contrast').children(label),
						Toggle(h, { label, value: on, onInput: (on) => change(changed(on)) }),
					)
			const textInput = (
				key: PropertyKey,
				label: string,
				options: {
					readonly placeholder?: string
					readonly type?: 'number' | 'text'
					readonly wrapperClass: string
					readonly inputClass?: string
				},
			) =>
				Input(h, {
					...options,
					key,
					id: `server-property-${key}`,
					value: value(key) ?? '',
					autocomplete: 'off',
					inputAttrs: { 'aria-label': label },
					onInput: (text) => change({ [key]: String(text ?? '') }),
				})

			const basic = [
				field(
					'gamemode',
					'Gamemode',
					SegmentedControl(h, {
						label: 'Gamemode',
						items: GAMEMODES.map((mode) => ({ value: mode, label: capitalized(mode) })),
						value: gamemode,
						onSelect: (mode) => change(gamemodeProperties(mode)),
					}),
				),
				gamemode !== 'hardcore' &&
					field(
						'difficulty',
						'Difficulty',
						SegmentedControl(h, {
							label: 'Difficulty',
							items: DIFFICULTIES.map((each) => ({ value: each, label: capitalized(each) })),
							value: DIFFICULTIES.find((each) => each === value('difficulty')) ?? 'normal',
							onSelect: (difficulty) => change({ difficulty }),
						}),
					),
				field(
					'maxPlayers',
					'Max players',
					textInput('maxPlayers', 'Max players', {
						type: 'number',
						placeholder: '20',
						wrapperClass: 'w-full max-w-[450px]',
					}),
				),
				field(
					'motd',
					'MOTD',
					textInput('motd', 'MOTD', {
						placeholder: 'A Minecraft Server',
						wrapperClass: 'w-full max-w-[450px]',
					}),
				),
				switchRow('allowFlight', 'Allow flight'),
				switchRow('allowCheats', 'Allow cheats'),
				switchRow('whiteList', 'Enable whitelist'),
				switchRow(
					'spawnProtection',
					'Enable spawn protection',
					spawnProtection !== undefined && spawnProtection !== '0',
					(on) => ({
						spawnProtection: !on
							? '0'
							: savedProtection === undefined || savedProtection === '0'
								? DEFAULT_SPAWN_PROTECTION
								: savedProtection,
					}),
				),
				spawnProtection !== undefined &&
					spawnProtection !== '0' &&
					visible('spawnProtection') &&
					h.div
						.key('radius')
						.class('flex h-10 items-center justify-between gap-4')
						.children(
							h.span.class('font-semibold text-contrast').children('Protection radius'),
							textInput('spawnProtection', 'Protection radius', {
								type: 'number',
								wrapperClass: 'w-[100px] shrink-0',
								inputClass: 'text-right',
							}),
						),
			]
			const advanced = ADVANCED_GROUPS.map(({ label, properties }) => ({
				label,
				properties: properties.filter(({ key }) => value(key) !== undefined && visible(key)),
			})).filter(({ properties }) => properties.length > 0)

			return h.div.class('flex flex-1 flex-col').children(
				h.div.class('flex flex-col gap-4').children(
					Object.keys(live).length === 0 &&
						Admonition(h, {
							type: 'warning',
							body: "Some expected properties are missing from your server.properties - this usually means the server hasn't completed its first startup yet.",
						}),
					h.div.children(
						'Edit the Minecraft server properties file here, or use the ',
						filesTab(),
						" to edit the full file. If you're unsure about a setting, the ",
						AutoLink(h, { to: 'https://minecraft.wiki/w/Server.properties', linkClass: LINK })
							.attrs({ target: '_blank', rel: 'noopener noreferrer' })
							.children('Minecraft Wiki'),
						' has more details.',
					),
					Input(h, {
						key: 'search',
						value: model.search,
						type: 'search',
						icon: SearchIcon,
						autocomplete: 'off',
						placeholder: 'Search server properties...',
						wrapperClass: 'w-full text-sm',
						inputAttrs: { 'aria-label': 'Search server properties' },
						onInput: (search) => Message.Searched({ search: String(search ?? '') }),
					}),
					h.div.class('flex flex-col gap-3 pb-2').children(
						basic.some((row) => row !== false) &&
							h.div
								.key('basic')
								.class('card-surface border-surface-5 bg-transparent p-4 pb-2 shadow-none')
								.children(h.div.class('flex w-full flex-col gap-1.5').children(basic)),
						advanced.length > 0 &&
							Accordion(h, {
								key: 'advanced',
								props: {
									overflowVisible: true,
									forceOpen: searching,
									hasTitle: true,
									buttonClass: 'flex w-full flex-col gap-2 bg-transparent m-0 p-0 border-none',
								},
								slots: {
									title: h.span
										.class('text-lg font-semibold text-contrast')
										.children('Advanced properties'),
									body: h.div.class('flex flex-col gap-6 pt-4').children(
										advanced.map((group) =>
											h.div
												.key(group.label)
												.class('flex flex-col gap-2.5')
												.children(
													h.h3
														.class('m-0 text-base font-semibold text-contrast')
														.children(group.label),
													h.div
														.class(
															'card-surface flex flex-col gap-4 border-surface-5 bg-transparent p-4 shadow-none sm:gap-2',
														)
														.children(
															group.properties.map(({ key, type }) => {
																const label = propertyName(key)
																return h.div
																	.key(key)
																	.class(
																		'flex min-h-10 gap-2',
																		type === 'toggle'
																			? 'flex-row items-center justify-between'
																			: 'flex-col sm:flex-row sm:items-center sm:justify-between',
																	)
																	.children(
																		h.span.class('font-semibold text-contrast').children(label),
																		type === 'toggle'
																			? Toggle(h, {
																					key: `toggle:${key}`,
																					label,
																					value: value(key) === 'true',
																					onInput: (on) => change({ [key]: String(on) }),
																				})
																			: textInput(key, label, {
																					type,
																					placeholder: 'Type here...',
																					wrapperClass: 'w-full sm:w-[320px]',
																				}),
																	)
															}),
														),
												),
										),
										h.div.children(
											'All other properties can be edited in server.properties via the ',
											filesTab(),
											'.',
										),
									),
								},
							}),
						searching &&
							advanced.length === 0 &&
							basic.every((row) => row === false) &&
							h.div
								.key('none')
								.class('flex flex-col items-center gap-2 py-8 text-center text-secondary')
								.children(
									SearchIcon(h).class('size-10').attr('aria-hidden', 'true'),
									h.span
										.class('text-lg font-semibold text-contrast')
										.children('No properties found'),
									h.span.children(`No properties match "${model.search}".`),
								),
					),
				),
				(propertiesPatch(saved, model.changes) !== null || saving) &&
					SaveBanner(h, {
						saving: saving || server.installing,
						onReset: Message.ClickedReset(),
						onSave: Message.ClickedSave({ power: null }),
						power: {
							stopped,
							transitioning: server.power === 'starting' || server.power === 'stopping',
							onSave: Message.ClickedSave({ power: stopped ? 'start' : 'restart' }),
						},
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(ServerProperties.layer, SaveProperties.layer, RefreshProperties.layer),
		),
	)
