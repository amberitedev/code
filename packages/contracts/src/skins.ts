/** The active Minecraft account's skins and capes, which the App keeps and sends to Mojang. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { hostPath } from './engine/shared'

export const SkinVariant = Schema.Literals(['CLASSIC', 'SLIM', 'UNKNOWN'])
export type SkinVariant = typeof SkinVariant.Type

/** How the App knows a skin: one of Minecraft's defaults, one the App keeps, or one from elsewhere. */
export const SkinSource = Schema.Literals(['default', 'custom', 'customExternal'])
export type SkinSource = typeof SkinSource.Type

export const Cape = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The cape's PNG. */
	texture: Schema.String,
	isEquipped: Schema.Boolean,
})
export type Cape = typeof Cape.Type

export const Skin = Schema.Struct({
	/** Names the texture: the same texture is the same skin. */
	textureKey: Schema.String,
	name: Schema.NullOr(Schema.String),
	/** The group a default skin shows under, such as a Minecraft release. */
	section: Schema.NullOr(Schema.String),
	variant: SkinVariant,
	capeId: Schema.NullOr(Schema.String),
	/** The skin's PNG, as a URL or a data URL. */
	texture: Schema.String,
	source: SkinSource,
	/** On the account now, or about to be: a change reaches Mojang a few seconds later. */
	isEquipped: Schema.Boolean,
})
export type Skin = typeof Skin.Type

/** A skin change needs a Minecraft account, and none is signed in. */
export class NoMinecraftAccount extends Schema.TaggedError<NoMinecraftAccount>()(
	'NoMinecraftAccount',
	{},
) {}

/** A skin texture must be a 64x64 or 64x32 PNG. */
export class InvalidSkinTexture extends Schema.TaggedError<InvalidSkinTexture>()(
	'InvalidSkinTexture',
	{},
) {}

/** A new or changed custom skin: its PNG, its arms, and the cape it wears. */
const CustomSkin = {
	texture: Schema.Uint8Array,
	variant: SkinVariant,
	cape: Schema.NullOr(Cape),
}

export const SkinRpcs = RpcGroup.make(
	/**
	 * The account's own and the default skins, again after each change to them or to the Minecraft
	 * account in use. With no Minecraft account, only the defaults.
	 */
	Rpc.make('WatchSkins', { success: Schema.Array(Skin), stream: true }),
	/** The account's capes, the same way. With no Minecraft account, none. */
	Rpc.make('WatchCapes', { success: Schema.Array(Cape), stream: true }),
	Rpc.make('EquipSkin', { payload: { skin: Skin }, error: NoMinecraftAccount }),
	/** Keeps a new custom skin and equips it, with the arms its texture is drawn for. */
	Rpc.make('AddCustomSkin', {
		payload: { texture: Schema.Uint8Array, cape: Schema.NullOr(Cape) },
		success: Skin,
		error: Schema.Union([NoMinecraftAccount, InvalidSkinTexture]),
	}),
	/** Changes a kept skin. `replaceTexture` gives it a new texture key. */
	Rpc.make('SaveCustomSkin', {
		payload: { skin: Skin, replaceTexture: Schema.Boolean, ...CustomSkin },
		success: Skin,
		error: Schema.Union([NoMinecraftAccount, InvalidSkinTexture]),
	}),
	Rpc.make('RemoveCustomSkin', { payload: { skin: Skin }, error: NoMinecraftAccount }),
	/** A skin texture as a 64x64 PNG, from a URL or a PNG file on the host. */
	Rpc.make('NormalizeSkinTexture', {
		payload: { url: Schema.NullOr(Schema.String), path: Schema.NullOr(hostPath()) },
		success: Schema.Uint8Array,
		error: InvalidSkinTexture,
	}),
	/** A PNG of the whole skin from the front, wearing the cape when one is given. Kept once made. */
	Rpc.make('RenderSkinPreview', {
		payload: { skin: Skin, capeTexture: Schema.NullOr(Schema.String) },
		success: Schema.Uint8Array,
	}),
)
