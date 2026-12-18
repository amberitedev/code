import { Desktop } from '@amberite/client-runtime/desktop'
import { Cape, Skin, SkinVariant } from '@amberite/contracts/skins'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Base64 from 'effect/encoding/Base64'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { RpcClientError } from 'effect/rpc'
import { Command, Component, Head, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { PageLayout } from '../shell/page-layout.ts'

const RpcError = Schema.instanceOf(RpcClientError.RpcClientError)

/** The account's own skins and Minecraft's defaults, live. */
class WatchSkins extends Query.StreamService<WatchSkins>()('skins/WatchSkins', {
	success: Schema.Array(Skin),
	error: RpcError,
}) {
	static readonly layer = this.toLayer(Effect.map(Desktop, (desktop) => () => desktop.WatchSkins()))
}

/** The account's capes, none without a Minecraft account, live. */
class WatchCapes extends Query.StreamService<WatchCapes>()('skins/WatchCapes', {
	success: Schema.Array(Cape),
	error: RpcError,
}) {
	static readonly layer = this.toLayer(Effect.map(Desktop, (desktop) => () => desktop.WatchCapes()))
}

/** A front view of a skin as a data URL, rendered by the host and kept. */
class SkinPreview extends Query.Service<SkinPreview>()('skins/SkinPreview', {
	args: { skin: Skin, capeTexture: Schema.NullOr(Schema.String) },
	success: Schema.String,
	error: RpcError,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (args) =>
				Effect.map(
					desktop.RenderSkinPreview(args),
					(png) => `data:image/png;base64,${Base64.encode(png)}`,
				),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedSkin: { skin: Skin },
	ClickedAdd: {},
	ClickedRemove: { skin: Skin },
	ConfirmedRemove: {},
	HidRemove: {},
	PickedVariant: { skin: Skin, variant: Schema.Literals(['CLASSIC', 'SLIM']) },
	PickedCape: { skin: Skin, cape: Schema.NullOr(Cape) },
	Failed: { title: Schema.String, detail: Schema.String },
	Done: {},
})

/** Why a skin change failed, in words. */
const failed = (title: string) => (error: { readonly _tag: string; readonly message: string }) =>
	Message.Failed({
		title,
		detail:
			error._tag === 'NoMinecraftAccount'
				? 'Sign in to a Minecraft account to change your skin.'
				: error._tag === 'InvalidSkinTexture'
					? 'A skin is a PNG of 64 by 64 or 64 by 32 pixels.'
					: error.message,
	})

const settle = (title: string) =>
	Effect.matchEffect({
		onSuccess: () => Effect.succeed(Message.Done()),
		onFailure: (error: { readonly _tag: string; readonly message: string }) =>
			Effect.succeed(failed(title)(error)),
	})

/** Wears a skin. Mojang hears of it a few seconds later. */
export class EquipSkin extends Command.Service<EquipSkin>()('skins/EquipSkin', {
	args: { skin: Skin },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ skin }) =>
					desktop.EquipSkin({ skin }).pipe(settle('Could not change your skin')),
		),
	)
}

/** Asks for a PNG, keeps it as a new skin and wears it, with the cape worn now. */
class AddSkin extends Command.Service<AddSkin>()('skins/AddSkin', {
	args: { cape: Schema.NullOr(Cape) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Desktop, Dialog.Dialog]),
			([desktop, dialog]) =>
				({ cape }) =>
					Effect.gen(function* () {
						const path = yield* dialog.openFile({ filters: [{ name: 'PNG', extensions: ['png'] }] })
						if (path === undefined) return Message.Done()
						const texture = yield* desktop.NormalizeSkinTexture({ url: null, path })
						yield* desktop.AddCustomSkin({ texture, cape })
						return Message.Done()
					}).pipe(Effect.catch((error) => Effect.succeed(failed('Could not add the skin')(error)))),
		),
	)
}

/** Changes a kept skin's arms or cape, keeping its texture, and wears it again if it was worn. */
class RestyleSkin extends Command.Service<RestyleSkin>()('skins/RestyleSkin', {
	args: { skin: Skin, variant: SkinVariant, cape: Schema.NullOr(Cape) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ skin, variant, cape }) =>
					Effect.gen(function* () {
						const texture = yield* desktop.NormalizeSkinTexture({ url: skin.texture, path: null })
						const saved = yield* desktop.SaveCustomSkin({
							skin,
							replaceTexture: false,
							texture,
							variant,
							cape,
						})
						// Mojang hears of a change only through an equip.
						if (skin.isEquipped) yield* desktop.EquipSkin({ skin: saved })
					}).pipe(settle('Could not change the skin')),
		),
	)
}

export class RemoveSkin extends Command.Service<RemoveSkin>()('skins/RemoveSkin', {
	args: { skin: Skin },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ skin }) =>
					desktop.RemoveCustomSkin({ skin }).pipe(settle('Could not remove the skin')),
		),
	)
}

/** A skin's picture, which the host renders once. */
const SkinPicture = Html.component({
	name: 'SkinPicture',
	props: Schema.Struct({ skin: Skin, capeTexture: Schema.NullOr(Schema.String) }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: {
		preview: {
			query: SkinPreview,
			args: ({ props }) => ({ skin: props.skin, capeTexture: props.capeTexture }),
		},
	},
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		AsyncResult.isSuccess(h.queries.preview)
			? h.img
					.attrs({ src: h.queries.preview.value, alt: h.props.skin.name ?? 'Skin' })
					.class('size-full object-contain [image-rendering:pixelated]')
			: AsyncResult.isFailure(h.queries.preview)
				? h.div
						.class(
							'flex size-full items-center justify-center rounded-xl bg-button-bg p-2 text-center text-sm text-secondary',
						)
						.children('No preview')
				: h.div.class('size-full rounded-xl bg-button-bg'),
})

const capeTextureOf = (skin: Skin, capes: ReadonlyArray<Cape>) =>
	capes.find(({ id }) => id === skin.capeId)?.texture ?? null

const DEFAULT_SECTION = 'Default skins'

/** The account's skins: those the App keeps, and one worn from elsewhere. */
const isOwn = ({ source }: Skin) => source !== 'default'

/** Groups the default skins by their section, in the order they come. */
const sectionsOf = (skins: ReadonlyArray<Skin>) => {
	const sections = new Map<string, Array<Skin>>()
	for (const skin of skins) {
		if (isOwn(skin)) continue
		const name = skin.section ?? DEFAULT_SECTION
		sections.set(name, [...(sections.get(name) ?? []), skin])
	}
	return [...sections]
}

const TILE =
	'relative flex aspect-[3/4] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-solid bg-bg-raised p-2 transition-colors hover:bg-button-bg'

/**
 * The skin selector: the skin worn now, the account's own skins and Minecraft's defaults. A click
 * wears one. Kept skins change arms and cape here.
 */
export const SkinsPageNoDeps = Html.component({
	name: 'SkinsPage',
	model: Schema.Struct({ removing: Schema.NullOr(Skin) }),
	message: Message,
	queries: {
		skins: { query: WatchSkins, args: () => ({}) },
		capes: { query: WatchCapes, args: () => ({}) },
	},
}).make({
	init: () => ({ removing: null }),
	update: {
		ClickedSkin: ($, { skin }) => (skin.isEquipped ? $.model : $.run(EquipSkin.make({ skin }))),
		ClickedAdd: ($) => {
			const capes = AsyncResult.isSuccess($.queries.capes) ? $.queries.capes.value : []
			return $.run(AddSkin.make({ cape: capes.find(({ isEquipped }) => isEquipped) ?? null }))
		},
		ClickedRemove: ($, { skin }) => $.evolve({ removing: skin }),
		HidRemove: ($) => $.evolve({ removing: null }),
		ConfirmedRemove: ($) =>
			$.model.removing === null
				? $.model
				: $.evolve({ removing: null }).run(RemoveSkin.make({ skin: $.model.removing })),
		PickedVariant: ($, { skin, variant }) => {
			const capes = AsyncResult.isSuccess($.queries.capes) ? $.queries.capes.value : []
			const cape = capes.find(({ id }) => id === skin.capeId) ?? null
			return $.run(RestyleSkin.make({ skin, variant, cape }))
		},
		PickedCape: ($, { skin, cape }) =>
			$.run(RestyleSkin.make({ skin, variant: skin.variant, cape })),
		Failed: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: { title, text: detail, type: 'error' } }),
			),
		Done: ($) => $.model,
	},
	head: () => [Head.title('Skins')],
	view: (h, model) => {
		const skins = AsyncResult.isSuccess(h.queries.skins) ? h.queries.skins.value : []
		const capes = AsyncResult.isSuccess(h.queries.capes) ? h.queries.capes.value : []
		const worn = skins.find(({ isEquipped }) => isEquipped)
		const tile = (skin: Skin) =>
			h.div
				.key(skin.textureKey)
				.class('relative')
				.children(
					h.button
						.attrs({
							type: 'button',
							'aria-label': skin.name ?? 'Skin',
							'aria-pressed': skin.isEquipped ? 'true' : 'false',
						})
						.class(`${TILE} w-full ${skin.isEquipped ? 'border-brand' : 'border-transparent'}`)
						.on('click', Message.ClickedSkin({ skin }))
						.children(
							SkinPicture(h, {
								key: `${skin.textureKey}:${skin.capeId ?? ''}`,
								props: { skin, capeTexture: capeTextureOf(skin, capes) },
							}),
						),
					skin.source === 'custom' &&
						Button(h, { type: 'quiet', size: 'sm' })
							.class('absolute right-1 top-1')
							.attr('aria-label', `Remove ${skin.name ?? 'skin'}`)
							.on('click', Message.ClickedRemove({ skin }))
							.children(TrashIcon(h)),
				)
		const grid = () => h.div.class('grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3')
		const heading = (text: string) =>
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(text)
		const choice = (label: string, selected: boolean, message: typeof Message.Type) =>
			Button(h, { type: selected ? 'colored' : 'base', color: selected ? 'brand' : undefined })
				.attr('aria-pressed', selected ? 'true' : 'false')
				.on('click', message)
				.children(label)
		const restyle =
			worn?.source === 'custom'
				? h.div
						.class('flex flex-col gap-3')
						.children(
							h.div
								.class('flex flex-wrap gap-2')
								.children(
									choice(
										'Wide arms',
										worn.variant !== 'SLIM',
										Message.PickedVariant({ skin: worn, variant: 'CLASSIC' }),
									),
									choice(
										'Slim arms',
										worn.variant === 'SLIM',
										Message.PickedVariant({ skin: worn, variant: 'SLIM' }),
									),
								),
							capes.length > 0 &&
								h.div
									.class('flex flex-wrap gap-2')
									.children(
										choice(
											'No cape',
											worn.capeId === null,
											Message.PickedCape({ skin: worn, cape: null }),
										),
										...capes.map((cape) =>
											choice(
												cape.name,
												worn.capeId === cape.id,
												Message.PickedCape({ skin: worn, cape }),
											),
										),
									),
						)
				: null
		const own = skins.filter(isOwn)
		const lists = AsyncResult.isFailure(h.queries.skins)
			? [
					h.div
						.class('flex flex-col gap-1 rounded-2xl bg-bg-raised p-4')
						.attr('role', 'alert')
						.children(
							h.span.class('font-semibold text-contrast').children('Could not load your skins'),
							h.span.class('text-secondary').children(causeMessage(h.queries.skins.cause)),
						),
				]
			: [
					heading('Saved skins'),
					grid().children(
						h.button
							.attrs({ type: 'button' })
							.class(`${TILE} border-dashed border-button-bg text-secondary`)
							.on('click', Message.ClickedAdd())
							.children(PlusIcon(h).class('size-8'), h.span.children('Add a skin')),
						...own.map(tile),
					),
					...sectionsOf(skins).flatMap(([name, section]) => [
						heading(name),
						grid().children(...section.map(tile)),
					]),
				]
		return h.div.class('contents').children(
			PageLayout(h, {
				main: h.div.class('flex gap-8 p-6 max-[800px]:flex-col').children(
					h.div
						.class(
							'sticky top-6 flex w-72 shrink-0 flex-col gap-4 self-start max-[800px]:static max-[800px]:w-full',
						)
						.children(
							h.h1.class('m-0 text-2xl font-bold text-contrast').children('Skins'),
							h.div.class('flex h-96 items-center justify-center').children(
								worn === undefined
									? h.div.class('size-full rounded-2xl bg-button-bg')
									: SkinPicture(h, {
											key: `worn:${worn.textureKey}:${worn.capeId ?? ''}`,
											props: { skin: worn, capeTexture: capeTextureOf(worn, capes) },
										}),
							),
							restyle,
						),
					h.div.class('flex min-w-0 flex-1 flex-col gap-6').children(...lists),
				),
			}),
			ConfirmModal(h, {
				key: 'remove',
				props: {
					open: model.removing !== null,
					title: 'Remove this skin?',
					description: 'It goes from your saved skins. A skin you wear stays on your account.',
					proceedLabel: 'Remove',
				},
				onEmit: {
					Proceed: () => Message.ConfirmedRemove(),
					Hide: () => Message.HidRemove(),
					AfterHide: () => Message.Done(),
				},
			}),
		)
	},
})

export const SkinsPage = SkinsPageNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchSkins.layer,
			WatchCapes.layer,
			SkinPreview.layer,
			EquipSkin.layer,
			AddSkin.layer,
			RestyleSkin.layer,
			RemoveSkin.layer,
		),
	),
)
