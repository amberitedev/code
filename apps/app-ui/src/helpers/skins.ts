import { type Cape, localFiles, type Skin, type SkinModel, skins } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

export type { Cape, Skin, SkinEars, SkinModel } from '@amberite/contracts/app'

export interface SkinTextureUrl {
	original: string
	normalized: string
}

const DEFAULT_MODEL_SORTING = ['Steve', 'Alex'] as string[]

const DEFAULT_MODELS: Record<string, SkinModel> = {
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

/**
 * The account's own skins, each `UNKNOWN` variant read from its texture. The old one returned at
 * once and filled the variants in place later; one that can't be read stays `UNKNOWN`.
 */
export const filterSavedSkins = (list: ReadonlyArray<Skin>) =>
	Effect.forEach(
		list.filter((s) => s.source !== 'default'),
		(skin) =>
			skin.variant === 'UNKNOWN'
				? determineModelType(skin.texture).pipe(
						Effect.map((variant): Skin => ({ ...skin, variant })),
						Effect.orElseSucceed(() => skin),
					)
				: Effect.succeed(skin),
	)

/** Whether a skin texture has the slim model's arms: SLIM when its outer arm pixels are clear. */
export const determineModelType = (texture: string) =>
	Effect.callback<'SLIM' | 'CLASSIC', Error>((resume) => {
		const canvas = document.createElement('canvas')
		const context = canvas.getContext('2d')

		if (!context) {
			resume(Effect.fail(new Error('Failed to create canvas rendering context.')))
			return
		}

		const image = new Image()
		image.crossOrigin = 'anonymous'
		image.src = texture

		image.onload = () => {
			canvas.width = image.width
			canvas.height = image.height

			context.drawImage(image, 0, 0)

			const armX = 54
			const armY = 20
			const armWidth = 2
			const armHeight = 12
			const imageData = context.getImageData(armX, armY, armWidth, armHeight).data
			for (let alphaIndex = 3; alphaIndex < imageData.length; alphaIndex += 4) {
				if (imageData[alphaIndex] !== 0) {
					resume(Effect.succeed('CLASSIC'))
					return
				}
			}

			canvas.remove()
			resume(Effect.succeed('SLIM'))
		}

		image.onerror = () => {
			canvas.remove()
			resume(Effect.fail(new Error('Failed to load the image.')))
		}
	})

export function filterDefaultSkins(list: ReadonlyArray<Skin>) {
	return list
		.filter(
			(s) =>
				s.source === 'default' &&
				(!s.name || !(s.name in DEFAULT_MODELS) || s.variant === DEFAULT_MODELS[s.name]),
		)
		.sort((a, b) => {
			const aIndex = a.name ? DEFAULT_MODEL_SORTING.indexOf(a.name) : -1
			const bIndex = b.name ? DEFAULT_MODEL_SORTING.indexOf(b.name) : -1
			return (aIndex === -1 ? Infinity : aIndex) - (bIndex === -1 ? Infinity : bIndex)
		})
}

export const get_available_capes = () => Local.use((local) => local.call(skins.listCapes))

export const get_available_skins = () => Local.use((local) => local.call(skins.listSkins))

export const equip_skin = (skin: Skin) =>
	Local.use((local) => local.call(skins.equipSkin, { body: skin }))

export const remove_custom_skin = (skin: Skin) =>
	Local.use((local) => local.call(skins.removeCustomSkin, { body: skin }))

export const set_custom_skin_order = (textureKeys: ReadonlyArray<string>) =>
	Local.use((local) => local.call(skins.setCustomSkinOrder, { body: [...textureKeys] }))

export const save_custom_skin = (
	skin: Skin,
	textureBlob: Uint8Array,
	variant: SkinModel,
	cape: Cape | undefined,
	replaceTexture: boolean,
) =>
	Local.use((local) =>
		local.call(skins.saveCustomSkin, {
			body: {
				skin,
				texture_blob: Array.from(textureBlob),
				variant,
				...(cape !== undefined && { cape }),
				replace_texture: replaceTexture,
			},
		}),
	)

/** The skin's texture as a 64x64 PNG `data:` URL. */
export const get_normalized_skin_texture = (skin: Skin) =>
	Effect.map(
		normalize_skin_texture(skin.texture),
		(data) => `data:image/png;base64,${btoa(String.fromCharCode(...data))}`,
	)

export const normalize_skin_texture = (texture: Uint8Array | string) =>
	Local.use((local) =>
		local.call(skins.normalizeSkinTexture, {
			body: typeof texture === 'string' ? texture : Array.from(texture),
		}),
	).pipe(Effect.flatMap((png) => readBytes(() => png.arrayBuffer())))

export const flush_pending_skin_change = () =>
	Local.use((local) => local.call(skins.flushPendingSkinChange, { query: {} }))

export const flush_pending_skin_change_for_profile = (profileId: string) =>
	Local.use((local) =>
		local.call(skins.flushPendingSkinChange, { query: { profile_id: profileId } }),
	)

/** A dropped file's bytes, read from this computer through the App. */
export const get_dragged_skin_data = (path: string) =>
	Local.use((local) => local.call(localFiles.readLocalFile, { query: { path } })).pipe(
		Effect.flatMap((response) => readBytes(() => response.arrayBuffer())),
	)

const readBytes = (read: () => Promise<ArrayBuffer>) =>
	Effect.tryPromise({
		try: async () => new Uint8Array(await read()),
		catch: (error) =>
			ApiCallError.of(0, 'network_error', error instanceof Error ? error.message : String(error)),
	})

/** The URL of the skin's full-body preview, rendering it if it is not cached. */
export const renderSkinPreview = (skin: Skin, capeTexture?: string) =>
	Local.use((local) =>
		local
			.call(skins.renderSkinPreview, { body: { skin, cape_texture: capeTexture ?? null } })
			.pipe(Effect.map((path) => local.fileUrl(path))),
	)

/** The URL of the skin's head image, rendering it if it is not cached. */
export const renderSkinHead = (skin: Skin) =>
	Local.use((local) =>
		local
			.call(skins.renderSkinHead, { body: skin })
			.pipe(Effect.map((path) => local.fileUrl(path))),
	)

/** Succeeds with `null` if the texture has no Ears data. */
export const getSkinEars = (texture: string, slim: boolean) =>
	Local.use((local) => local.call(skins.getSkinEars, { body: { texture, slim } }))
