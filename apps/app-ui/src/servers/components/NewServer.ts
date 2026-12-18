import { ModLoader } from '@amberite/contracts/engine'
import { Cores } from '@amberite/client-runtime/core'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Chips } from '@amberite/effect-ui/components/base/Chips'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { failureMessage } from '../servers.ts'

/** Modrinth did not list Minecraft's versions. */
class VersionsUnlisted extends Schema.TaggedError<VersionsUnlisted>()('VersionsUnlisted', {}) {}

/** Minecraft's releases, newest first, as Modrinth lists them. */
class ReleaseVersions extends Query.Service<ReleaseVersions>()('servers/ReleaseVersions', {
	args: {},
	success: Schema.Array(Schema.String),
	error: VersionsUnlisted,
	staleTime: '1 hour',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) => () =>
				modrinth.api.tags.getGameVersions().pipe(
					Effect.map((versions) =>
						versions.filter((each) => each.versionType === 'release').map((each) => each.version),
					),
					Effect.mapError(() => new VersionsUnlisted()),
				),
		),
	)
}

const LOADERS: ReadonlyArray<ModLoader> = [
	'vanilla',
	'paper',
	'fabric',
	'quilt',
	'forge',
	'neoforge',
]

const Message = UiSchema.TaggedEnum({
	PickedCore: { coreId: Schema.String },
	UpdatedName: { name: Schema.String },
	PickedLoader: { loader: ModLoader },
	PickedVersion: { gameVersion: Schema.String },
	Submitted: {},
	NeedsEula: { url: Schema.String },
	ClickedAcceptEula: {},
	Created: { serverId: Schema.String },
	Failed: { message: Schema.String },
	Hid: {},
})

export const NewServerEvents = UiSchema.TaggedEnum({
	/** The server was made on `coreId` and its install started. */
	Created: { coreId: Schema.String, serverId: Schema.String },
	/** It closed. The parent sets `open` false. */
	Hide: {},
})

const setup = {
	coreId: Schema.String,
	name: Schema.String,
	loader: ModLoader,
	gameVersion: Schema.String,
}

/**
 * Makes the server, then starts its install. A Core whose owner has not accepted Minecraft's EULA
 * refuses, and its EULA's link is shown instead; `acceptEula` accepts it first.
 */
class CreateServer extends Command.Service<CreateServer>()('servers/CreateServer', {
	args: { ...setup, acceptEula: Schema.Boolean },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, name, loader, gameVersion, acceptEula }) =>
					Effect.scoped(
						Effect.gen(function* () {
							const core = yield* cores.client(coreId)
							if (acceptEula) yield* core.AcceptEula()
							const created = yield* core.CreateServer({ name }).pipe(
								Effect.map(({ serverId }) => serverId),
								Effect.catchTags({ EulaNotAccepted: () => Effect.succeed(null) }),
							)
							if (created === null) {
								const { url } = yield* core.GetEula()
								return Message.NeedsEula({ url })
							}
							yield* core.InstallLoader({
								serverId: created,
								loader,
								loaderVersion: null,
								gameVersion,
							})
							return Message.Created({ serverId: created })
						}),
					).pipe(
						Effect.matchCause({
							onSuccess: (message) => message,
							onFailure: (cause) =>
								Message.Failed({ message: failureMessage(Cause.squash(cause)) }),
						}),
					),
		),
	)
}

/** A new server on one of the account's Cores: its name, loader and Minecraft version. */
export const NewServer = Html.component({
	name: 'NewServer',
	props: Schema.Struct({
		open: Schema.Boolean,
		cores: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
	}),
	model: Schema.Struct({
		coreId: Schema.NullOr(Schema.String),
		name: Schema.String,
		loader: ModLoader,
		gameVersion: Schema.NullOr(Schema.String),
		/** The EULA's link, while the Core waits for it to be accepted. */
		eula: Schema.NullOr(Schema.String),
		error: Schema.String,
	}),
	message: Message,
	events: NewServerEvents,
	queries: { versions: { query: ReleaseVersions, args: () => ({}) } },
})
	.make({
		init: () => ({
			coreId: null,
			name: '',
			loader: 'vanilla',
			gameVersion: null,
			eula: null,
			error: '',
		}),
		update: ($, message) => {
			const submit = () => {
				const coreId = $.model.coreId ?? $.props.cores[0]?.id
				const gameVersion =
					$.model.gameVersion ?? AsyncResult.getOrElse($.queries.versions, () => [])[0]
				const name = $.model.name.trim()
				if (name === '') return $.evolve({ error: 'Name the server.' })
				if (coreId === undefined || gameVersion === undefined) return $.model
				return $.evolve({ error: '' }).run(
					CreateServer.make({
						coreId,
						name,
						loader: $.model.loader,
						gameVersion,
						acceptEula: $.model.eula !== null,
					}),
				)
			}
			return Message.match(message, {
				PickedCore: ({ coreId }) => $.evolve({ coreId }),
				UpdatedName: ({ name }) => $.evolve({ name, error: '' }),
				PickedLoader: ({ loader }) => $.evolve({ loader }),
				PickedVersion: ({ gameVersion }) => $.evolve({ gameVersion }),
				Submitted: submit,
				NeedsEula: ({ url }) => $.evolve({ eula: url }),
				ClickedAcceptEula: submit,
				Created: ({ serverId }) =>
					$.evolve({ name: '', eula: null, error: '' }).emit(
						NewServerEvents.Created({
							coreId: $.model.coreId ?? $.props.cores[0]?.id ?? '',
							serverId,
						}),
					),
				Failed: ({ message }) => $.evolve({ error: message }),
				Hid: () => $.evolve({ eula: null, error: '' }).emit(NewServerEvents.Hide()),
			})
		},
		view: (h, model) => {
			const creating = h.isRunning(CreateServer)
			const coreId = model.coreId ?? h.props.cores[0]?.id ?? null
			const versions = AsyncResult.getOrElse(h.queries.versions, () => [])
			const gameVersion = model.gameVersion ?? versions[0] ?? null
			const error =
				model.error !== '' &&
				h.p.class('m-0 text-sm text-red').attr('role', 'alert').children(model.error)
			return NewModal(h, {
				props: { open: h.props.open, header: 'New server', maxWidth: '40rem', width: '100%' },
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.children(
						model.eula !== null
							? h.div
									.key('eula')
									.class('flex flex-col gap-4')
									.children(
										h.p
											.class('m-0')
											.children(
												"To run Minecraft servers on this Core, you have to accept Mojang's End User License Agreement.",
											),
										h.a
											.class('font-medium text-brand hover:underline')
											.attr('href', model.eula)
											.attr('target', '_blank')
											.attr('rel', 'noopener noreferrer')
											.children('Read the Minecraft EULA'),
										error,
										h.div
											.class('flex justify-end gap-2')
											.children(
												Button(h, { disabled: creating })
													.on('click', Message.Hid())
													.children('Cancel'),
												Button(h, { type: 'colored', color: 'brand', loading: creating })
													.on('click', Message.ClickedAcceptEula())
													.children('Accept and create'),
											),
									)
							: h.form
									.key('setup')
									.class('flex flex-col gap-4')
									.on('submit', Message.Submitted())
									.children(
										h.props.cores.length > 1 &&
											h.div.class('flex flex-col gap-2').children(
												h.span.class('font-semibold text-contrast').children('Core'),
												Chips(h, {
													items: h.props.cores.map(({ id }) => id),
													selected: coreId,
													neverEmpty: true,
													ariaLabel: 'Core',
													formatLabel: (id) =>
														h.props.cores.find((core) => core.id === id)?.name ?? id,
													onInput: (id) => Message.PickedCore({ coreId: id ?? '' }),
												}),
											),
										h.label.class('flex flex-col gap-2').children(
											h.span.class('font-semibold text-contrast').children('Name'),
											Input(h, {
												key: 'name',
												value: model.name,
												placeholder: 'My server',
												maxlength: 64,
												onInput: (value) => Message.UpdatedName({ name: String(value ?? '') }),
											}),
										),
										h.div.class('flex flex-col gap-2').children(
											h.span.class('font-semibold text-contrast').children('Loader'),
											Chips(h, {
												items: LOADERS,
												selected: model.loader,
												neverEmpty: true,
												capitalize: true,
												ariaLabel: 'Loader',
												formatLabel: (loader) => (loader === 'neoforge' ? 'NeoForge' : loader),
												onInput: (loader) => Message.PickedLoader({ loader: loader ?? 'vanilla' }),
											}),
										),
										h.label.class('flex flex-col gap-2').children(
											h.span.class('font-semibold text-contrast').children('Minecraft version'),
											AsyncResult.isFailure(h.queries.versions)
												? h.span
														.class('text-sm text-red')
														.children('Could not load Minecraft versions. Check your connection.')
												: h.select
														.class(
															'h-10 w-full rounded-xl border-none bg-button-bg px-3 text-primary',
														)
														.attr('aria-label', 'Minecraft version')
														.on('change', ({ value }) =>
															Message.PickedVersion({ gameVersion: value }),
														)
														.children(
															versions.map((version) =>
																h.option
																	.key(version)
																	.attr('value', version)
																	.attr('selected', version === gameVersion ? '' : undefined)
																	.children(version),
															),
														),
										),
										error,
										h.div.class('flex justify-end gap-2').children(
											Button(h, { disabled: creating })
												.on('click', Message.Hid())
												.children('Cancel'),
											Button(h, {
												type: 'colored',
												color: 'brand',
												nativeType: 'submit',
												loading: creating,
												disabled: coreId === null || gameVersion === null,
											}).children('Create server'),
										),
									),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ReleaseVersions.layer, CreateServer.layer)))
