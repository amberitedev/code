import { Desktop } from '@amberite/client-runtime/desktop'
import { Cape, InvalidSkinTexture, Skin } from '@amberite/contracts/skins'
import {
	WatchClientSettings,
	WatchMinecraftAccounts,
} from '@amberite/client-runtime/queries/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { SkinPreviewRenderer } from '@amberite/ui/components/skin/SkinPreviewRenderer'
import { SkinButton } from '@amberite/ui/components/skin/SkinButton'
import { SkinLikeTextButton } from '@amberite/ui/components/skin/SkinLikeTextButton'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import WindowsIcon from '@modrinth/assets/external/windows.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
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

import { SignInToMinecraft } from '../account/components/MinecraftAccounts.ts'
import { causeMessage } from '../causeMessage.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { Editor, EditSkinModal } from './EditSkinModal.ts'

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

/** A skin's 64x64 texture as a data URL for the 3D preview, as the old App normalized it. */
class SkinTexture extends Query.Service<SkinTexture>()('skins/SkinTexture', {
	args: { skin: Skin },
	success: Schema.String,
	error: Schema.Union([RpcError, InvalidSkinTexture]),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ skin }) =>
					desktop.NormalizeSkinTexture({ url: skin.texture, path: null }).pipe(
						Effect.map((png) => `data:image/png;base64,${Base64.encode(png)}`),
						// A texture already in hand, such as one just picked, shows as it is.
						Effect.catch((error) =>
							skin.texture.startsWith('data:image/')
								? Effect.succeed(skin.texture)
								: Effect.fail(error),
						),
					),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	PickedSkin: { skin: Skin },
	ClickedReset: {},
	ClickedApply: {},
	ClickedEdit: { skin: Skin },
	HidEdit: {},
	EditHidden: {},
	ClickedAdd: {},
	DroppedSkin: { file: Schema.instanceOf(File) },
	DraggedSkin: { over: Schema.Boolean },
	ClickedReplaceTexture: {},
	PickedTexture: { texture: Schema.String, variant: Schema.Literals(['CLASSIC', 'SLIM']) },
	PickedVariant: { variant: Schema.Literals(['CLASSIC', 'SLIM']) },
	PickedCape: { capeId: Schema.NullOr(Schema.String) },
	ClickedSave: {},
	Saved: {},
	ClickedRemove: { skin: Skin },
	ConfirmedRemove: {},
	HidRemove: {},
	ToggledSection: { key: Schema.String, open: Schema.Boolean },
	ClickedSignIn: {},
	Failed: { title: Schema.String, detail: Schema.String },
	Done: {},
})

/** Why a skin change failed, in words. */
const failed = (title: string) => (error: { readonly _tag: string; readonly message: string }) =>
	error.message.includes('429')
		? Message.Failed({
				title: 'Slow down!',
				detail:
					"You're changing your skin too frequently. Mojang's servers have temporarily blocked further requests. Please wait a moment before trying again.",
			})
		: Message.Failed({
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

/** The arms a texture is drawn for: a slim one leaves the arm's outer columns clear. */
const armsOf = (texture: string) =>
	Effect.tryPromise({
		try: async () => {
			const image = new Image()
			image.src = texture
			await image.decode()
			const canvas = document.createElement('canvas')
			canvas.width = image.width
			canvas.height = image.height
			const context = canvas.getContext('2d')
			if (context === null) return 'CLASSIC' as const
			context.drawImage(image, 0, 0)
			const { data } = context.getImageData(54, 20, 2, 12)
			for (let alpha = 3; alpha < data.length; alpha += 4) {
				if (data[alpha] !== 0) return 'CLASSIC' as const
			}
			return 'SLIM' as const
		},
		// An image the browser cannot read keeps the usual arms.
		catch: () => 'unreadable',
	}).pipe(Effect.orElseSucceed(() => 'CLASSIC' as const))

/** Reads a skin PNG, from the file picker or dropped on the page, for the edit dialog. */
class PickSkinTexture extends Command.Service<PickSkinTexture>()('skins/PickSkinTexture', {
	args: { file: Schema.NullOr(Schema.instanceOf(File)) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Desktop, Dialog.Dialog]),
			([desktop, dialog]) =>
				({ file }) =>
					Effect.gen(function* () {
						const source =
							file === null
								? {
										url: null,
										path: yield* dialog.openFile({
											filters: [{ name: 'PNG', extensions: ['png'] }],
										}),
									}
								: {
										url: `data:image/png;base64,${Base64.encode(
											new Uint8Array(yield* Effect.promise(() => file.arrayBuffer())),
										)}`,
										path: null,
									}
						if (source.url === null && source.path === undefined) return Message.Done()
						const png = yield* desktop.NormalizeSkinTexture({
							url: source.url,
							path: source.path ?? null,
						})
						const texture = `data:image/png;base64,${Base64.encode(png)}`
						return Message.PickedTexture({ texture, variant: yield* armsOf(texture) })
					}).pipe(Effect.catch((error) => Effect.succeed(failed('Error processing file')(error)))),
		),
	)
}

/**
 * Keeps what the edit dialog holds, as the old dialog saved it: a new skin joins the saved ones
 * without being worn, and an edited one is worn again if it was worn.
 */
export class SaveSkin extends Command.Service<SaveSkin>()('skins/SaveSkin', {
	args: { editor: Editor, cape: Schema.NullOr(Cape) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ editor: { skin, upload, variant }, cape }) =>
					Effect.gen(function* () {
						const url = upload ?? skin?.texture
						if (url === undefined) return Message.Done()
						const texture = yield* desktop.NormalizeSkinTexture({ url, path: null })
						if (skin === null) {
							yield* desktop.SaveCustomSkin({
								skin: {
									textureKey: '',
									name: null,
									section: null,
									variant,
									capeId: cape?.id ?? null,
									texture: url,
									source: 'custom',
									isEquipped: false,
								},
								replaceTexture: true,
								texture,
								variant,
								cape,
							})
							return Message.Saved()
						}
						const saved = yield* desktop.SaveCustomSkin({
							skin,
							replaceTexture: upload !== null,
							texture,
							variant,
							cape,
						})
						// Mojang hears of a change only through an equip.
						if (skin.isEquipped) yield* desktop.EquipSkin({ skin: saved })
						return Message.Saved()
					}).pipe(
						Effect.catch((error) => Effect.succeed(failed('Could not save the skin')(error))),
					),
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

/** Signs in to Minecraft, as the demo banner offers. A closed window is no failure. */
const SignIn = SignInToMinecraft

/** A card's skin picture, which the host renders once. It stays a skeleton, then fades in. */
const SkinPicture = Html.component({
	name: 'SkinPicture',
	props: Schema.Struct({
		skin: Skin,
		capeTexture: Schema.NullOr(Schema.String),
	}),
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
					.attrs({ src: h.queries.preview.value, alt: '' })
					.class('size-full object-contain [image-rendering:pixelated]', 'skin-button__fade-in')
			: AsyncResult.isFailure(h.queries.preview)
				? h.div
						.class(
							'flex size-full items-center justify-center rounded-xl bg-button-bg p-2 text-center text-sm text-secondary',
						)
						.children('No preview')
				: h.div.class('size-full', 'skin-button__skeleton'),
})

const capeTextureOf = (skin: Skin, capes: ReadonlyArray<Cape>) =>
	capes.find(({ id }) => id === skin.capeId)?.texture ?? null

const DEFAULT_SECTION = 'Default skins'

/** The account's skins: those the App keeps, and one worn from elsewhere. */
const isOwn = ({ source }: Skin) => source !== 'default'

/** The same skin, with the same arms and cape. */
const same = (a: Skin | undefined, b: Skin | undefined) =>
	a !== undefined &&
	b !== undefined &&
	a.source === b.source &&
	a.textureKey === b.textureKey &&
	a.variant === b.variant &&
	a.capeId === b.capeId

/** The arms each named default skin shows; the launcher lists every default with both. */
const DEFAULT_MODELS: Readonly<Record<string, Skin['variant']>> = {
	Steve: 'CLASSIC',
	Alex: 'SLIM',
	Zuri: 'CLASSIC',
	Sunny: 'CLASSIC',
	Noor: 'SLIM',
	Makena: 'SLIM',
	Kai: 'CLASSIC',
	Efe: 'SLIM',
	Ari: 'CLASSIC',
}
const DEFAULT_ORDER = ['Steve', 'Alex']

/** The default skins as the old App showed them: one variant each, Steve and Alex first. */
export const defaultSkins = (skins: ReadonlyArray<Skin>) =>
	skins
		.filter(
			({ source, name, variant }) =>
				source === 'default' &&
				(name === null || !Object.hasOwn(DEFAULT_MODELS, name) || variant === DEFAULT_MODELS[name]),
		)
		.toSorted((a, b) => rank(a) - rank(b))

const rank = ({ name }: Skin) => {
	const index = name === null ? -1 : DEFAULT_ORDER.indexOf(name)
	return index === -1 ? DEFAULT_ORDER.length : index
}

/** Groups the default skins by their section, "Default skins" first, as the old App sorted them. */
const sectionsOf = (skins: ReadonlyArray<Skin>) => {
	const sections = new Map<string, Array<Skin>>()
	for (const skin of defaultSkins(skins)) {
		const name = skin.section ?? DEFAULT_SECTION
		// Modrinth Pride skins are for donors, which the App cannot tell yet.
		if (name === 'Modrinth Pride') continue
		sections.set(name, [...(sections.get(name) ?? []), skin])
	}
	return [...sections].sort(
		([a], [b]) => Number(b === DEFAULT_SECTION) - Number(a === DEFAULT_SECTION),
	)
}

const GRID =
	'grid w-full grid-cols-3 gap-3 min-[1300px]:grid-cols-4 min-[1750px]:grid-cols-5 min-[2050px]:grid-cols-6'
const CARD = 'relative aspect-[31/40] w-full min-w-0 box-border rounded-xl'

/**
 * The skin selector: the skin worn now, previewed beside the account's own skins and Minecraft's
 * defaults. A click previews one, Apply wears it. Kept skins change arms and cape under Edit skin.
 */
export const SkinsPageNoDeps = Html.component({
	name: 'SkinsPage',
	model: Schema.Struct({
		removing: Schema.NullOr(Skin),
		/** The skin being previewed, none while the worn one shows. */
		previewing: Schema.NullOr(Skin),
		/** What the edit dialog holds; it outlives `editOpen` while the dialog closes. */
		editor: Schema.NullOr(Editor),
		editOpen: Schema.Boolean,
		/** A file is dragged over the Add skin tile. */
		dragging: Schema.Boolean,
		closedSections: Schema.Array(Schema.String),
	}),
	message: Message,
	queries: {
		skins: { query: WatchSkins, args: () => ({}) },
		capes: { query: WatchCapes, args: () => ({}) },
		accounts: { query: WatchMinecraftAccounts, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		// The texture of the skin the preview shows.
		texture: {
			queryMany: SkinTexture,
			args: ({ model, queries }) => {
				const skins = AsyncResult.isSuccess(queries.skins) ? queries.skins.value : []
				const shown = model.previewing ?? skins.find(({ isEquipped }) => isEquipped)
				return shown === undefined ? [] : [{ skin: shown }]
			},
		},
		// The texture of the skin in the edit dialog, until one is picked there.
		editTexture: {
			queryMany: SkinTexture,
			args: ({ model }) =>
				model.editor?.skin && model.editor.upload === null ? [{ skin: model.editor.skin }] : [],
		},
	},
}).make({
	init: () => ({
		removing: null,
		previewing: null,
		editor: null,
		editOpen: false,
		dragging: false,
		closedSections: [],
	}),
	update: {
		PickedSkin: ($, { skin }) => {
			const worn = AsyncResult.isSuccess($.queries.skins)
				? $.queries.skins.value.find(({ isEquipped }) => isEquipped)
				: undefined
			return $.evolve({ previewing: same(worn, skin) ? null : skin })
		},
		ClickedReset: ($) => $.evolve({ previewing: null }),
		ClickedApply: ($) =>
			$.model.previewing === null
				? $.model
				: $.evolve({ previewing: null }).run(EquipSkin.make({ skin: $.model.previewing })),
		ClickedEdit: ($, { skin }) =>
			$.evolve({
				editor: { skin, upload: null, variant: skin.variant, capeId: skin.capeId, saving: false },
				editOpen: true,
			}),
		HidEdit: ($) => $.evolve({ editOpen: false }),
		EditHidden: ($) => ($.model.editOpen ? $.model : $.evolve({ editor: null })),
		ClickedAdd: ($) => $.run(PickSkinTexture.make({ file: null })),
		DroppedSkin: ($, { file }) => $.evolve({ dragging: false }).run(PickSkinTexture.make({ file })),
		DraggedSkin: ($, { over }) => $.evolve({ dragging: over }),
		ClickedReplaceTexture: ($) => $.run(PickSkinTexture.make({ file: null })),
		PickedTexture: ($, { texture, variant }) =>
			$.model.editOpen && $.model.editor?.skin
				? $.evolve({ editor: { ...$.model.editor, upload: texture } })
				: $.evolve({
						editor: { skin: null, upload: texture, variant, capeId: null, saving: false },
						editOpen: true,
					}),
		PickedVariant: ($, { variant }) =>
			$.model.editor === null ? $.model : $.evolve({ editor: { ...$.model.editor, variant } }),
		PickedCape: ($, { capeId }) =>
			$.model.editor === null ? $.model : $.evolve({ editor: { ...$.model.editor, capeId } }),
		ClickedSave: ($) => {
			const editor = $.model.editor
			if (editor === null || editor.saving) return $.model
			const capes = AsyncResult.isSuccess($.queries.capes) ? $.queries.capes.value : []
			return $.evolve({ editor: { ...editor, saving: true } }).run(
				SaveSkin.make({ editor, cape: capes.find(({ id }) => id === editor.capeId) ?? null }),
			)
		},
		Saved: ($) => $.evolve({ editOpen: false }),
		ClickedRemove: ($, { skin }) => $.evolve({ removing: skin }),
		HidRemove: ($) => $.evolve({ removing: null }),
		ConfirmedRemove: ($) =>
			$.model.removing === null
				? $.model
				: $.evolve({ removing: null }).run(RemoveSkin.make({ skin: $.model.removing })),
		ToggledSection: ($, { key, open }) =>
			$.evolve({
				closedSections: open
					? $.model.closedSections.filter((closed) => closed !== key)
					: [...$.model.closedSections.filter((closed) => closed !== key), key],
			}),
		ClickedSignIn: ($) =>
			$.run(
				SignIn.make().pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: (failure) =>
							Message.Failed({ title: 'Could not sign in', detail: failure.detail }),
					}),
				),
			),
		Failed: ($, { title, detail }) =>
			$.evolve({
				editor: $.model.editor === null ? null : { ...$.model.editor, saving: false },
			}).send(
				Notifications,
				NotificationChange.Added({ notification: { title, text: detail, type: 'error' } }),
			),
		Done: ($) => $.model,
	},
	head: () => [Head.title('Skins')],
	view: (h, model) => {
		const skins = AsyncResult.isSuccess(h.queries.skins) ? h.queries.skins.value : []
		const capes = AsyncResult.isSuccess(h.queries.capes) ? h.queries.capes.value : []
		const demo = AsyncResult.isSuccess(h.queries.accounts) && h.queries.accounts.value.length === 0
		const worn = skins.find(({ isEquipped }) => isEquipped)
		const shown = model.previewing ?? worn
		const textureResult = h.queries.texture[0]?.result
		const editTextureResult = h.queries.editTexture[0]?.result
		const settings = AsyncResult.isSuccess(h.queries.settings)
			? h.queries.settings.value
			: undefined
		const accountName = AsyncResult.isSuccess(h.queries.accounts)
			? h.queries.accounts.value.find(({ active }) => active)?.name
			: undefined
		const nametag = settings?.hideNametagSkinsPage === true ? undefined : accountName
		const pending = model.previewing !== null && !same(model.previewing, worn)
		const picture = (skin: Skin) =>
			SkinPicture(h, {
				key: `card:${skin.textureKey}:${skin.variant}:${skin.capeId ?? ''}`,
				props: { skin, capeTexture: capeTextureOf(skin, capes) },
			})
		const editButton = (skin: Skin) =>
			Button(h, { type: 'colored', color: 'brand' })
				.attr('aria-label', 'Edit skin')
				.class('pointer-events-auto')
				.on('click', Message.ClickedEdit({ skin }))
				.children(EditIcon(h), 'Edit')
		const card = (skin: Skin) =>
			h.div
				.key(`${skin.source}:${skin.textureKey}:${skin.variant}:${skin.capeId ?? ''}`)
				.class(CARD)
				.children(
					SkinButton(h, {
						key: skin.textureKey,
						label: skin.name === null ? 'Select skin' : `Select ${skin.name}`,
						tooltip: skin.source === 'default' ? (skin.name ?? undefined) : undefined,
						selected: same(shown, skin),
						active: pending && same(worn, skin),
						onSelect: Message.PickedSkin({ skin }),
						image: picture(skin),
						overlayButtons: h.span.class('contents').children(
							editButton(skin),
							skin.source === 'custom' &&
								!skin.isEquipped &&
								Tooltip(h, {
									key: `delete:${skin.textureKey}`,
									text: 'Delete skin',
									trigger: IconButton(h, { label: 'Delete skin', type: 'colored', color: 'red' })
										.class('pointer-events-auto')
										.on('click', Message.ClickedRemove({ skin }))
										.children(TrashIcon(h)),
								}),
						),
					}),
				)
		const section = (
			key: string,
			title: string,
			children: ReadonlyArray<unknown>,
			first: boolean,
		) => {
			const open = !model.closedSections.includes(key)
			return h.div
				.key(key)
				.class(first ? 'pt-1' : 'pt-6')
				.children(
					Accordion(h, {
						key: `accordion:${key}`,
						props: {
							openByDefault: open,
							buttonClass:
								'group flex w-full items-center gap-[6px] bg-transparent m-0 p-0 border-none cursor-pointer text-left',
							contentClass: 'pt-2',
							hasButton: true,
						},
						onEmit: {
							OnOpen: () => Message.ToggledSection({ key, open: true }),
							OnClose: () => Message.ToggledSection({ key, open: false }),
						},
						slots: {
							button: h.span
								.class('contents')
								.children(
									DropdownIcon(h).class(
										'size-6 shrink-0 text-primary transition-transform duration-300',
										open && 'rotate-180',
									),
									h.span
										.class('min-w-0 text-xl font-semibold leading-7 text-primary')
										.children(title),
								),
							body: h.div.class(GRID).children(...(children as never[])),
						},
					}),
				)
		}
		const own = skins.filter(isOwn)
		const sections = AsyncResult.isFailure(h.queries.skins)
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
					section(
						'saved-skins',
						'Saved skins',
						[
							h.div
								.key('add')
								.class(`${CARD} *:size-full`)
								.children(
									SkinLikeTextButton(h, {
										key: 'add',
										dropzone: true,
										dragActive: model.dragging,
										onDragEnter: Message.DraggedSkin({ over: true }),
										onDragLeave: Message.DraggedSkin({ over: false }),
										icon: PlusIcon(h).class('size-8'),
										label: 'Add skin',
										subtitle: 'Drag and drop',
										onClick: Message.ClickedAdd(),
										onDrop: ({ files }) => {
											const file = files.find(
												({ name, type }) =>
													type === 'image/png' || name.toLowerCase().endsWith('.png'),
											)
											return file === undefined
												? Message.DraggedSkin({ over: false })
												: Message.DroppedSkin({ file })
										},
									}),
								),
							...own.map(card),
						],
						true,
					),
					...sectionsOf(skins).map(([name, list]) =>
						section(`default-skins-${name}`, name, list.map(card), false),
					),
				]
		const bigButton = (kind: 'base' | 'colored') =>
			Button(
				h,
				kind === 'base'
					? { type: 'base', size: 'lg' }
					: { type: 'colored', color: 'brand', size: 'lg' },
			)
		const subtitle = h.div
			.class('skin-preview-subtitle flex w-full flex-col items-center gap-6')
			.children(
				pending
					? h.div.class('flex w-full flex-wrap items-center justify-center gap-1.5').children(
							bigButton('base')
								.attr('aria-label', 'Reset')
								.on('click', Message.ClickedReset())
								.children(RotateCounterClockwiseIcon(h), h.span.children('Reset')),
							Tooltip(h, {
								key: 'apply',
								text: demo ? 'Sign in to apply skins.' : undefined,
								trigger: bigButton('colored')
									.attr('aria-label', 'Apply')
									.disabled(demo)
									.on('click', Message.ClickedApply())
									.children(CheckIcon(h), h.span.children('Apply')),
							}),
						)
					: bigButton('base')
							.disabled(shown === undefined)
							.on(
								'click',
								shown === undefined ? Message.Done() : Message.ClickedEdit({ skin: shown }),
							)
							.children(EditIcon(h), 'Edit skin'),
			)
		return h.div.class('contents').children(
			PageLayout(h, {
				main: h.div.class('contents').children(
					h.div
						.class(
							'box-border grid grow grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)] gap-10 p-4 max-[700px]:grid-cols-1',
							demo && 'pb-40',
						)
						.children(
							h.div.class('sticky top-6 self-start p-2 pt-0').children(
								h.h1
									.class('m-0 flex items-center gap-2 text-2xl font-bold')
									.children('Skin selector'),
								h.div
									.class(
										'ml-5 mt-4 flex h-[calc(80vh-1rem)] items-center justify-center max-[700px]:h-[calc(50vh-1rem)]',
										// The demo banner covers Edit skin in a short window, or a narrow one where its text
										// wraps, so there the preview stops above the banner.
										demo &&
											'[@media(max-width:1199px),(max-height:764px)]:max-h-[calc(100vh-15rem)]',
									)
									.children(
										SkinPreviewRenderer(h, {
											props: {
												textureSrc:
													textureResult !== undefined && AsyncResult.isSuccess(textureResult)
														? textureResult.value
														: '',
												...(shown !== undefined && capeTextureOf(shown, capes) !== null
													? { capeSrc: capeTextureOf(shown, capes) as string }
													: {}),
												variant: shown?.variant ?? 'CLASSIC',
												...(nametag === undefined ? {} : { nametag }),
												initialRotation: Math.PI / 8,
												hasSubtitle: true,
												hasNametagBadge: pending,
											},
											slots: {
												subtitle,
												nametagBadge: h.div
													.class(
														'flex items-center justify-center gap-1.5 rounded-full border border-solid border-brand-blue bg-bg-blue px-3 py-1 text-base font-semibold leading-6 text-brand-blue',
													)
													.children(EyeIcon(h).class('size-5 shrink-0'), 'Previewing'),
											},
										}),
									),
							),
							h.div.class('pt-2').children(...sections),
						),
					demo &&
						h.div
							.class('sticky bottom-0 z-20 w-full p-4 pt-0')
							.children(
								h.div
									.class(
										'mx-auto flex w-full max-w-5xl items-center justify-between gap-3 rounded-xl border border-solid border-surface-5 bg-surface-3 p-4',
									)
									.children(
										h.div
											.class('flex min-w-0 grow items-start gap-3')
											.children(
												InfoIcon(h).class('size-6 shrink-0 text-blue'),
												h.div
													.class('flex min-w-0 flex-col gap-1')
													.children(
														h.p
															.class('m-0 text-lg font-semibold leading-6 text-contrast')
															.children('Editing with a demo account'),
														h.p
															.class('m-0 text-base leading-6 text-primary')
															.children(
																'Sign in to your Minecraft account to save and apply skins!',
															),
													),
											),
										Button(h, { type: 'colored', color: 'brand' })
											.on('click', Message.ClickedSignIn())
											.children(WindowsIcon(h), 'Sign in to Microsoft'),
									),
							),
				),
			}),
			EditSkinModal(h, {
				open: model.editOpen,
				editor: model.editor,
				capes,
				demo,
				textureSrc:
					model.editor?.upload ??
					(editTextureResult !== undefined && AsyncResult.isSuccess(editTextureResult)
						? editTextureResult.value
						: ''),
				on: {
					hide: Message.HidEdit(),
					afterHide: Message.EditHidden(),
					replaceTexture: Message.ClickedReplaceTexture(),
					pickVariant: (variant) => Message.PickedVariant({ variant }),
					pickCape: (capeId) => Message.PickedCape({ capeId }),
					save: Message.ClickedSave(),
				},
			}),
			ConfirmModal(h, {
				key: 'remove',
				props: {
					open: model.removing !== null,
					title: 'Are you sure you want to delete this skin?',
					description:
						'This will permanently delete the selected skin. This action cannot be undone.',
					proceedLabel: 'Delete',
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
			WatchMinecraftAccounts.layer,
			WatchClientSettings.layer,
			SkinPreview.layer,
			SkinTexture.layer,
			EquipSkin.layer,
			PickSkinTexture.layer,
			SaveSkin.layer,
			RemoveSkin.layer,
			SignInToMinecraft.layer,
		),
	),
)
