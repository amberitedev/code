import type { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'

// `@modrinth/assets`' `categoryIconMap` and `loaderIconMap`, keyed by file name as they are.
const byName = (icons: Record<string, Icon>) =>
	Object.fromEntries(
		Object.entries(icons).map(([path, icon]) => [path.slice(path.lastIndexOf('/') + 1, -4), icon]),
	)
const categoryIcons = byName(
	import.meta.glob<Icon>('../../../../assets/icons/tags/categories/*.svg', {
		query: '?view',
		import: 'default',
		eager: true,
	}),
)
const loaderIcons = byName(
	import.meta.glob<Icon>('../../../../assets/icons/tags/loaders/*.svg', {
		query: '?view',
		import: 'default',
		eager: true,
	}),
)

export const getCategoryIcon = (name: string) =>
	name ? categoryIcons[name.toLowerCase()] : undefined
export const getLoaderIcon = (name: string) => (name ? loaderIcons[name.toLowerCase()] : undefined)
/** A loader's icon, else a category's. */
export const getTagIcon = (name: string) => getLoaderIcon(name) ?? getCategoryIcon(name)

/** A loader's or category's icon, or nothing for an unknown tag. */
export const TagIcon = <M>(
	h: Html.H<M>,
	{
		tag,
		enforceType,
	}: { readonly tag: string; readonly enforceType?: 'loader' | 'category' | undefined },
) =>
	(enforceType === 'loader'
		? getLoaderIcon(tag)
		: enforceType === 'category'
			? getCategoryIcon(tag)
			: getTagIcon(tag))?.(h)
