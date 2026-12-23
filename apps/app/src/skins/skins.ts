import type { Skin } from '@amberite/contracts/skins'

/**
 * The same texture, arms and cape. The source is left out: a default skin given a cape is kept as
 * one of the account's own.
 */
export const sameSkin = (a: Skin | null | undefined, b: Skin | null | undefined) =>
	a != null &&
	b != null &&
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

const rank = ({ name }: Skin) => {
	const index = name === null ? -1 : DEFAULT_ORDER.indexOf(name)
	return index === -1 ? DEFAULT_ORDER.length : index
}

/** The default skins, one variant each, Steve and Alex first. */
const defaultSkins = (skins: ReadonlyArray<Skin>) =>
	skins
		.filter(
			({ source, name, variant }) =>
				source === 'default' &&
				(name === null || !Object.hasOwn(DEFAULT_MODELS, name) || variant === DEFAULT_MODELS[name]),
		)
		.toSorted((a, b) => rank(a) - rank(b))

export const SAVED_SECTION = 'saved-skins'
const DEFAULT_SECTION = 'Default skins'

export interface SkinSection {
	/** `SAVED_SECTION`, or the default skins' section name. */
	readonly key: string
	readonly title: string
	readonly skins: ReadonlyArray<Skin>
}

/**
 * The sections the page lists: the account's own skins, then the defaults, "Default skins" first.
 * A search keeps a whole section whose title matches, else its skins whose name does. A section
 * with nothing to show is left out.
 */
export const skinSections = (
	skins: ReadonlyArray<Skin>,
	search: string,
	titleOf: (key: string) => string,
): ReadonlyArray<SkinSection> => {
	const defaults = new Map<string, Array<Skin>>([[DEFAULT_SECTION, []]])
	for (const skin of defaultSkins(skins)) {
		const name = skin.section ?? DEFAULT_SECTION
		// Modrinth Pride skins are for donors, which the App cannot tell yet.
		if (name === 'Modrinth Pride') continue
		defaults.set(name, [...(defaults.get(name) ?? []), skin])
	}
	const query = search.trim().toLowerCase()
	return [
		[SAVED_SECTION, skins.filter(({ source }) => source !== 'default')] as const,
		...defaults,
	].flatMap(([key, all]) => {
		const title = titleOf(key)
		const shown = title.toLowerCase().includes(query)
			? all
			: all.filter(({ name }) => name?.toLowerCase().includes(query))
		return shown.length === 0 ? [] : [{ key, title, skins: shown }]
	})
}
