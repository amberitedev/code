/// <reference types="vite/client" />
import type { Skin } from '@amberite/contracts/skins'

import source from '../../../../apps/desktop/src/skins/minecraft_skins/assets/default/default_skins.rs?raw'

/** The section names `default_skins.rs` gives its constants. */
const sections = new Map(
	Array.from(source.matchAll(/const (\w+_SECTION): &str = "([^"]+)";/g), ([, name, title]) => [
		name,
		title,
	]),
)

/**
 * The default skins the desktop host bundles, read from its own list so the two never drift. With no
 * Minecraft account, the host wears the classic Steve.
 */
export const defaultSkins: ReadonlyArray<Skin> = Array.from(
	source.matchAll(
		/texture_key: Arc::from\("([^"]+)"\),\s*name: (?:Some\(Arc::from\("([^"]*)"\)\)|None),\s*section: (?:Some\(Arc::from\((\w+)\)\)|None),\s*variant: MinecraftSkinVariant::(\w+),\s*cape_id: None,\s*texture: Arc::from\(Url::try_from\(\s*"([^"]+)"/g,
	),
	([, textureKey, name, section, variant, texture]) => ({
		textureKey: textureKey!,
		name: name ?? null,
		section: section === undefined ? null : (sections.get(section) ?? null),
		variant: variant === 'Slim' ? 'SLIM' : 'CLASSIC',
		capeId: null,
		texture: texture!,
		source: 'default',
		isEquipped: name === 'Steve' && variant === 'Classic',
	}),
)
