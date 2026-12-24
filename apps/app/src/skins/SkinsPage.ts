import type { MinecraftAccount } from '@amberite/contracts/accounts'
import { Desktop } from '@amberite/client-runtime/desktop'
import { MinecraftSignIn, MinecraftUnreachable } from '@amberite/contracts/accounts'
import { Cape, InvalidSkinTexture, Skin } from '@amberite/contracts/skins'
import {
	WatchClientSettings,
	WatchMinecraftAccounts,
} from '@amberite/client-runtime/queries/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { SkinPreviewRenderer } from '@amberite/ui/components/skin/SkinPreviewRenderer'
import { SkinButton } from '@amberite/ui/components/skin/SkinButton'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import WindowsIcon from '@modrinth/assets/external/windows.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Base64 from 'effect/encoding/Base64'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Predicate from 'effect/Predicate'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { RpcClientError } from 'effect/rpc'
import { Command, Component, Head, Mount, Query, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { SignInToMinecraft } from '../account/components/MinecraftAccounts.ts'
import { AccountWindows, AskedAlsoYours } from '../account/windows.ts'
import { causeMessage } from '../causeMessage.ts'
import { PageLayout } from '../shell/page-layout.ts'
import { Editor, EditSkinModal, Upload } from './EditSkinModal.ts'
import { failureReasons, failureTitles, sectionMessages, skinMessages } from './messages.ts'
import { sameSkin, SAVED_SECTION, skinKey, skinSections } from './skins.ts'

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
				Effect.map(desktop.RenderSkinPreview(args), (png) => `${PNG_URL}${Base64.encode(png)}`),
		),
	)
}

const PNG_URL = 'data:image/png;base64,'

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
						Effect.map((png) => `${PNG_URL}${Base64.encode(png)}`),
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

/** Whether Minecraft's servers answer. While they don't, skins can be looked at but not changed. */
class MinecraftReachable extends Query.Service<MinecraftReachable>()('skins/MinecraftReachable', {
	success: Schema.Void,
	error: Schema.Union([RpcError, MinecraftUnreachable]),
	staleTime: 0,
	refetchInterval: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.CheckMinecraftReachable()),
	)
}

const FailureReason = Schema.Literals(['rateLimit', 'noAccount', 'notASkin', 'other'])

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	ChangedConnectivity: { online: Schema.Boolean },
	ChangedWorn: {},
	PickedSkin: { skin: Skin },
	ClickedReset: {},
	ClickedApply: {},
	ClickedEdit: { skin: Skin },
	HidEdit: {},
	EditHidden: {},
	ClickedAdd: {},
	DroppedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	ClickedReplaceTexture: {},
	PickedTexture: { upload: Upload, variant: Schema.Literals(['CLASSIC', 'SLIM']) },
	PickedVariant: { variant: Schema.Literals(['CLASSIC', 'SLIM']) },
	PickedCape: { capeId: Schema.NullOr(Schema.String) },
	ClickedSave: {},
	Saved: { skin: Skin },
	ClickedRemove: { skin: Skin },
	ConfirmedRemove: {},
	HidRemove: {},
	ToggledSection: { key: Schema.String, open: Schema.Boolean },
	ClickedSignIn: {},
	SignedIn: { signedIn: Schema.NullOr(MinecraftSignIn) },
	Failed: {
		during: Schema.Literals(['equip', 'file', 'save', 'remove', 'signIn']),
		reason: FailureReason,
		detail: Schema.String,
	},
	Done: {},
})

type Failed = Extract<typeof Message.Type, { readonly _tag: 'Failed' }>

const reasonOf = (error: unknown, detail: string): Failed['reason'] => {
	if (/429 Too Many Requests|client error \(429/.test(detail)) return 'rateLimit'
	if (Predicate.isTagged(error, 'NoMinecraftAccount')) return 'noAccount'
	return Predicate.isTagged(error, 'InvalidSkinTexture') ? 'notASkin' : 'other'
}

/** Ends a skin change that failed as `Failed`. The host answers a broken PNG with a defect. */
const orFailed = (during: Failed['during']) => {
	const failed = (error: unknown) => {
		const detail = error instanceof Error ? error.message : String(error)
		return Effect.succeed(Message.Failed({ during, reason: reasonOf(error, detail), detail }))
	}
	return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
		effect.pipe(Effect.catch(failed), Effect.catchDefect(failed))
}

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
					desktop.EquipSkin({ skin }).pipe(Effect.as(Message.Done()), orFailed('equip')),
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
export class PickSkinTexture extends Command.Service<PickSkinTexture>()('skins/PickSkinTexture', {
	args: { file: Schema.NullOr(Schema.instanceOf(File)) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Desktop, Dialog.Dialog, FileSystem.FileSystem]),
			([desktop, dialog, fs]) =>
				({ file }) =>
					Effect.gen(function* () {
						const bytes =
							file === null
								? yield* Effect.flatMap(
										dialog.openFile({ filters: [{ name: 'PNG', extensions: ['png'] }] }),
										(path) => (path === undefined ? Effect.undefined : fs.readFile(path)),
									)
								: new Uint8Array(yield* Effect.promise(() => file.arrayBuffer()))
						if (bytes === undefined) return Message.Done()
						const original = `${PNG_URL}${Base64.encode(bytes)}`
						const png = yield* desktop.NormalizeSkinTexture({ url: original, path: null })
						return Message.PickedTexture({
							upload: { original, preview: `${PNG_URL}${Base64.encode(png)}` },
							// The host fills the arms' clear columns, so only the file itself tells a slim skin.
							variant: yield* armsOf(original),
						})
					}).pipe(orFailed('file')),
		),
	)
}

/**
 * Keeps what the edit dialog holds, as Modrinth's dialog does: a new skin joins the saved ones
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
						const url = upload?.original ?? skin?.texture
						if (url === undefined) return Message.Done()
						const texture = url.startsWith(PNG_URL)
							? yield* Effect.fromResult(Base64.decode(url.slice(PNG_URL.length)))
							: yield* desktop.NormalizeSkinTexture({ url, path: null })
						if (skin === null) {
							const added = yield* desktop.SaveCustomSkin({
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
							return Message.Saved({ skin: added })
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
						return Message.Saved({ skin: saved })
					}).pipe(orFailed('save')),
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
					desktop.RemoveCustomSkin({ skin }).pipe(Effect.as(Message.Done()), orFailed('remove')),
		),
	)
}

/** Signs in to Minecraft, as the demo banner offers. A closed window is no failure. */
const SignIn = SignInToMinecraft

/** Ends once the element is in view of the page's scroller, or 200px from it. */
const InView = Mount.make('SkinInView', {}, (element: HTMLElement) =>
	Effect.callback<void>((resume) => {
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some(({ isIntersecting }) => isIntersecting)) return
				observer.disconnect()
				resume(Effect.void)
			},
			{ root: element.closest('[data-overlayscrollbars-viewport]'), rootMargin: '200px' },
		)
		observer.observe(element)
		return Effect.sync(() => observer.disconnect())
	}),
)

const PictureMessage = UiSchema.TaggedEnum({ CameIntoView: {} })

/**
 * A card's skin picture, which the host renders once, when the card first comes into view. It
 * stays a skeleton, then fades in.
 */
const SkinPicture = Html.component({
	name: 'SkinPicture',
	props: Schema.Struct({
		skin: Skin,
		capeTexture: Schema.NullOr(Schema.String),
	}),
	model: Schema.Struct({ seen: Schema.Boolean }),
	message: PictureMessage,
	reads: { intl: I18n },
	queries: {
		preview: {
			queryMany: SkinPreview,
			args: ({ props, model }) =>
				model.seen ? [{ skin: props.skin, capeTexture: props.capeTexture }] : [],
		},
	},
}).make({
	init: () => ({ seen: false }),
	update: { CameIntoView: ($) => $.evolve({ seen: true }) },
	view: (h) => {
		const preview = h.queries.preview[0]?.result ?? AsyncResult.initial()
		return h.div
			.class('absolute inset-0')
			.onMount(InView({}).pipe(Mount.map(() => PictureMessage.CameIntoView())))
			.children(
				AsyncResult.isSuccess(preview)
					? h.img
							.attrs({ src: preview.value, alt: '' })
							.class('size-full object-contain [image-rendering:pixelated]', 'skin-button__fade-in')
					: AsyncResult.isFailure(preview)
						? h.div
								.class(
									'flex size-full items-center justify-center rounded-xl bg-button-bg p-2 text-center text-sm text-secondary',
								)
								.children(h.reads.intl.formatMessage(skinMessages.noPreview))
						: h.div.class('size-full', 'skin-button__skeleton'),
			)
	},
})

const capeTextureOf = (skin: Skin, capes: ReadonlyArray<Cape>) =>
	capes.find(({ id }) => id === skin.capeId)?.texture ?? null

const wornOf = (skins: AsyncResult.AsyncResult<ReadonlyArray<Skin>, unknown>) =>
	AsyncResult.isSuccess(skins) ? skins.value.find(({ isEquipped }) => isEquipped) : undefined

const isPng = ({ name, type }: File) => type === 'image/png' || name.toLowerCase().endsWith('.png')

const titleOf = (intl: VIntl) => (key: string) => {
	if (key === SAVED_SECTION) return intl.formatMessage(skinMessages.savedSkins)
	return Object.hasOwn(sectionMessages, key)
		? intl.formatMessage(sectionMessages[key as keyof typeof sectionMessages])
		: key
}

const GRID =
	'grid w-full grid-cols-3 gap-3 min-[1300px]:grid-cols-4 min-[1750px]:grid-cols-5 min-[2050px]:grid-cols-6'
const CARD = 'relative aspect-[31/40] w-full min-w-0 box-border rounded-xl'

const activeAccount = (
	accounts: AsyncResult.AsyncResult<ReadonlyArray<MinecraftAccount>, unknown>,
) => (AsyncResult.isSuccess(accounts) ? accounts.value.find(({ active }) => active) : undefined)

/**
 * The skin selector: the skin worn now, previewed beside the account's own skins and Minecraft's
 * defaults. A click previews one, Apply wears it. Kept skins change arms and cape under Edit skin.
 * A PNG dropped anywhere on the list adds a skin.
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
		search: Schema.String,
		online: Schema.Boolean,
		closedSections: Schema.Array(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		reachable: { query: MinecraftReachable, args: () => ({}) },
		skins: { query: WatchSkins, args: () => ({}) },
		capes: { query: WatchCapes, args: () => ({}) },
		accounts: { query: WatchMinecraftAccounts, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		// The texture of the skin the preview shows.
		texture: {
			queryMany: SkinTexture,
			args: ({ model, queries }) => {
				const shown = model.previewing ?? wornOf(queries.skins)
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
		search: '',
		online: true,
		closedSections: [],
	}),
	update: {
		Searched: ($, { search }) => {
			// A closed section that a search hides comes back open, as in Modrinth.
			const listed = skinSections(
				AsyncResult.isSuccess($.queries.skins) ? $.queries.skins.value : [],
				search,
				titleOf($.reads.intl),
			).map(({ key }) => key)
			return $.evolve({
				search,
				closedSections: $.model.closedSections.filter((key) => listed.includes(key)),
			})
		},
		ChangedConnectivity: ($, { online }) => $.evolve({ online }),
		ChangedWorn: ($) => $.evolve({ previewing: null }),
		PickedSkin: ($, { skin }) =>
			$.evolve({ previewing: sameSkin(wornOf($.queries.skins), skin) ? null : skin }),
		ClickedReset: ($) => $.evolve({ previewing: null }),
		ClickedApply: ($) =>
			$.model.previewing === null ? $.model : $.run(EquipSkin.make({ skin: $.model.previewing })),
		ClickedEdit: ($, { skin }) =>
			$.evolve({
				editor: { skin, upload: null, variant: skin.variant, capeId: skin.capeId, saving: false },
				editOpen: true,
			}),
		HidEdit: ($) => $.evolve({ editOpen: false }),
		EditHidden: ($) => ($.model.editOpen ? $.model : $.evolve({ editor: null })),
		ClickedAdd: ($) => $.run(PickSkinTexture.make({ file: null })),
		DroppedFiles: ($, { files }) => {
			const file = files.find(isPng)
			return file === undefined ? $.model : $.run(PickSkinTexture.make({ file }))
		},
		ClickedReplaceTexture: ($) => $.run(PickSkinTexture.make({ file: null })),
		PickedTexture: ($, { upload, variant }) =>
			$.model.editOpen && $.model.editor?.skin
				? $.evolve({ editor: { ...$.model.editor, upload } })
				: $.evolve({
						editor: { skin: null, upload, variant, capeId: null, saving: false },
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
		Saved: ($, { skin }) => {
			const edited = $.model.editor?.skin
			return $.evolve({
				editOpen: false,
				previewing: sameSkin($.model.previewing, edited) ? skin : $.model.previewing,
			})
		},
		ClickedRemove: ($, { skin }) => $.evolve({ removing: skin }),
		HidRemove: ($) => $.evolve({ removing: null }),
		ConfirmedRemove: ($) =>
			$.model.removing === null
				? $.model
				: $.evolve({
						removing: null,
						previewing: sameSkin($.model.previewing, $.model.removing) ? null : $.model.previewing,
					}).run(RemoveSkin.make({ skin: $.model.removing })),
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
						onSuccess: (signedIn) => Message.SignedIn({ signedIn }),
						onFailure: (failure) =>
							Message.Failed({ during: 'signIn', reason: 'other', detail: failure.detail }),
					}),
				),
			),
		SignedIn: ($, { signedIn }) =>
			signedIn?.askAboutOthers
				? $.send(AccountWindows, AskedAlsoYours({ minecraftId: signedIn.minecraftId }))
				: $.model,
		Failed: ($, { during, reason, detail }) => {
			const { intl } = $.reads
			return $.evolve({
				editor: $.model.editor === null ? null : { ...$.model.editor, saving: false },
			}).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: intl.formatMessage(
							reason === 'rateLimit' ? failureReasons.rateLimitTitle : failureTitles[during],
						),
						text: reason === 'other' ? detail : intl.formatMessage(failureReasons[reason]),
						type: 'error',
					},
				}),
			)
		},
		Done: ($) => $.model,
	},
	subscriptions: ({ queries }) => [
		HtmlSubscription.onConnectivity((online) => Message.ChangedConnectivity({ online })),
		// Applying a skin or switching account ends the preview. Two accounts can wear the same skin.
		Subscription.make(
			'worn',
			`${activeAccount(queries.accounts)?.id ?? ''}:${skinKey(wornOf(queries.skins))}`,
			() => Stream.make(Message.ChangedWorn()),
		),
	],
	head: () => [Head.title('Skins')],
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const skins = AsyncResult.isSuccess(h.queries.skins) ? h.queries.skins.value : []
		const capes = AsyncResult.isSuccess(h.queries.capes) ? h.queries.capes.value : []
		const demo = AsyncResult.isSuccess(h.queries.accounts) && h.queries.accounts.value.length === 0
		const signedIn = AsyncResult.isSuccess(h.queries.accounts) && !demo
		const readOnly = signedIn && (!model.online || AsyncResult.isFailure(h.queries.reachable))
		const applying = h.isRunning(EquipSkin)
		const signingIn = h.isRunning(SignIn)
		const worn = wornOf(h.queries.skins)
		// The listed skin says whether it is one of the account's own now.
		const shown = skins.find((skin) => sameSkin(skin, model.previewing)) ?? model.previewing ?? worn
		const textureResult = h.queries.texture[0]?.result
		const editTextureResult = h.queries.editTexture[0]?.result
		const settings = AsyncResult.isSuccess(h.queries.settings)
			? h.queries.settings.value
			: undefined
		const accountName = activeAccount(h.queries.accounts)?.name
		const nametag = settings?.hideNametagSkinsPage === true ? undefined : accountName
		const pending = model.previewing !== null && !sameSkin(model.previewing, worn)
		const picture = (skin: Skin) =>
			SkinPicture(h, {
				key: `card:${skinKey(skin)}`,
				props: { skin, capeTexture: capeTextureOf(skin, capes) },
			})
		const editButton = (skin: Skin) =>
			Button(h, { type: 'colored', color: 'brand' })
				.attr('aria-label', t(skinMessages.editSkin))
				.class('pointer-events-auto')
				.on('click', Message.ClickedEdit({ skin }))
				.children(EditIcon(h), t(commonMessages.editButton))
		const card = (skin: Skin) =>
			h.div
				.key(`${skin.source}:${skinKey(skin)}`)
				.class(CARD)
				.children(
					SkinButton(h, {
						key: skin.textureKey,
						label:
							skin.name === null
								? t(skinMessages.selectSkin)
								: t(skinMessages.selectNamedSkin, { name: skin.name }),
						tooltip: skin.source === 'default' ? (skin.name ?? undefined) : undefined,
						selected: sameSkin(shown, skin),
						active: pending && sameSkin(worn, skin),
						disabled: readOnly,
						onSelect: Message.PickedSkin({ skin }),
						image: picture(skin),
						overlayButtons: h.span.class('contents').children(
							editButton(skin),
							skin.source === 'custom' &&
								!skin.isEquipped &&
								Tooltip(h, {
									key: `delete:${skin.textureKey}`,
									text: t(skinMessages.deleteSkin),
									trigger: IconButton(h, {
										label: t(skinMessages.deleteSkin),
										type: 'colored',
										color: 'red',
									})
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
			cards: ReadonlyArray<ReturnType<typeof card>>,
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
							overflowVisible: true,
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
										'size-6 shrink-0 text-primary transition-[transform,color] duration-300 group-hover:text-contrast',
										open && 'rotate-180',
									),
									h.span
										.class(
											'min-w-0 text-xl font-semibold leading-7 text-primary transition-colors duration-300 group-hover:text-contrast',
										)
										.children(title),
								),
							body: h.div.class(GRID).children(...cards),
						},
					}),
				)
		}
		const sections = AsyncResult.isFailure(h.queries.skins)
			? [
					h.div
						.class('flex flex-col gap-1 rounded-2xl bg-bg-raised p-4')
						.attr('role', 'alert')
						.children(
							h.span.class('font-semibold text-contrast').children(t(skinMessages.loadFailed)),
							h.span.class('text-secondary').children(causeMessage(h.queries.skins.cause)),
						),
				]
			: skinSections(skins, model.search, titleOf(intl)).map(({ key, title, skins }, index) =>
					section(key, title, skins.map(card), index === 0),
				)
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
								.attr('aria-label', t(commonMessages.resetButton))
								.disabled(applying || readOnly)
								.on('click', Message.ClickedReset())
								.children(
									RotateCounterClockwiseIcon(h),
									h.span.children(t(commonMessages.resetButton)),
								),
							Tooltip(h, {
								key: 'apply',
								text: demo ? t(skinMessages.demoApply) : undefined,
								trigger: bigButton('colored')
									.attr('aria-label', t(skinMessages.apply))
									.disabled(demo || applying || readOnly)
									.on('click', Message.ClickedApply())
									.children(
										applying ? SpinnerIcon(h) : CheckIcon(h),
										h.span.children(t(skinMessages.apply)),
									),
							}),
						)
					: bigButton('base')
							.disabled(shown === undefined || readOnly)
							.on(
								'click',
								shown === undefined ? Message.Done() : Message.ClickedEdit({ skin: shown }),
							)
							.children(EditIcon(h), t(skinMessages.editSkin)),
			)
		return h.div.class('contents').children(
			PageLayout(h, {
				main: h.div.class('contents').children(
					h.div
						.class(
							'box-border grid grow grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)] gap-10 p-6 max-[700px]:grid-cols-1',
						)
						.children(
							h.div.class('sticky top-6 self-start').children(
								h.h1
									.class('m-0 flex items-center gap-2 text-2xl font-semibold text-contrast')
									.children(t(skinMessages.title)),
								h.div
									.class(
										'ml-5 mt-3 flex h-[calc(80vh-1rem)] items-center justify-center max-[700px]:h-[calc(50vh-1rem)]',
										// The demo banner covers Edit skin in a short window, or a narrow one where its text
										// wraps, so there the preview stops above the banner.
										demo &&
											'[@media(max-width:1199px),(max-height:824px)]:max-h-[calc(100vh-17rem)]',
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
													.children(
														EyeIcon(h).class('size-5 shrink-0'),
														t(skinMessages.previewing),
													),
											},
										}),
									),
							),
							FileDrop(h, {
								key: 'drop',
								props: { multiple: true, disabled: readOnly },
								onEmit: {
									Picked: ({ files }) => Message.DroppedFiles({ files }),
									Rejected: () => undefined,
								},
								view: (drop) =>
									drop.root(h.div.class('relative flex flex-col gap-4')).children(
										h.div.class('flex w-full flex-row items-center justify-end gap-2').children(
											Input(h, {
												key: 'search',
												value: model.search,
												onInput: (value) => Message.Searched({ search: String(value ?? '') }),
												icon: SearchIcon,
												autocomplete: 'off',
												size: 'medium',
												appearance: 'transparent',
												wrapperClass: 'w-full md:w-72 !border-surface-5',
												inputClass: 'text-sm!',
												clearable: true,
												clearLabel: t(commonMessages.clearButton),
												placeholder: t(skinMessages.searchPlaceholder),
												inputAttrs: { 'aria-label': t(skinMessages.searchPlaceholder) },
											}),
											Button(h, { type: 'colored', color: 'brand', size: 'lg' })
												.disabled(readOnly)
												.on('click', Message.ClickedAdd())
												.children(PlusIcon(h).attr('aria-hidden', 'true'), t(skinMessages.addSkin)),
										),
										h.div.children(...sections),
										drop.dragOver &&
											h.div
												.class(
													'pointer-events-none absolute -inset-3 z-10 flex items-center justify-center rounded-[20px] border-2 border-dashed border-brand bg-surface-1/80',
												)
												.children(
													h.div
														.class('flex flex-col items-center gap-2 text-contrast')
														.children(
															UploadIcon(h).class('size-12'),
															h.p
																.class('m-0 text-xl font-semibold')
																.children(t(skinMessages.dropToAddSkin)),
														),
												),
									),
							}),
							demo &&
								h.div.class('sticky bottom-6 z-20 col-span-full').children(
									h.div
										.class(
											'card-shadow mx-auto flex w-full max-w-5xl items-center justify-between gap-3 rounded-[20px] border border-solid border-surface-5 bg-surface-3 p-4',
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
																.children(t(skinMessages.demoTitle)),
															h.p
																.class('m-0 text-base leading-6 text-primary')
																.children(t(skinMessages.demoDescription)),
														),
												),
											Button(h, { type: 'colored', color: 'brand' })
												.disabled(signingIn)
												.on('click', Message.ClickedSignIn())
												.children(
													signingIn ? SpinnerIcon(h) : WindowsIcon(h),
													t(skinMessages.signIn),
												),
										),
								),
						),
				),
			}),
			EditSkinModal(h, {
				intl,
				open: model.editOpen,
				editor: model.editor,
				capes,
				demo,
				textureSrc:
					model.editor?.upload?.preview ??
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
					title: t(skinMessages.deleteTitle),
					description: t(skinMessages.deleteDescription),
					proceedLabel: t(commonMessages.deleteLabel),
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
			MinecraftReachable.layer,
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
