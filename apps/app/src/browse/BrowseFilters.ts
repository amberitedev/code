import type { Category, GameVersion, Loader } from '@amberite/contracts/modrinth'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { getCategoryIcon, getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import {
	getCategoryHeaderMessage,
	getCategoryMessage,
	getLoaderMessage,
} from '@amberite/ui/utils/tag-messages'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import type { Html } from 'effect/ui/html'

export type FilterValue = { readonly type: string; readonly option: string }

export interface FilterGroup {
	readonly id: string
	readonly title: string
	readonly options: ReadonlyArray<{
		readonly id: string
		readonly label: string
		readonly icon: Icon | undefined
		readonly color: string | undefined
	}>
}

const messages = defineMessages({
	gameVersion: { id: 'search.filter_type.game_version', defaultMessage: 'Game version' },
	loader: { id: 'search.filter_type.mod_loader', defaultMessage: 'Loader' },
	category: { id: 'header.category.category', defaultMessage: 'Category' },
	lockedGameVersion: {
		id: 'search.filter.locked.instance-game-version.title',
		defaultMessage: 'Game version is provided by the instance',
	},
	lockedLoader: {
		id: 'search.filter.locked.instance-loader.title',
		defaultMessage: 'Loader is provided by the instance',
	},
	lockedDescription: {
		id: 'search.filter.locked.default.description',
		defaultMessage: 'Unlocking this filter may allow you to install incompatible content.',
	},
	unlock: { id: 'search.filter.locked.default.unlock', defaultMessage: 'Unlock filter' },
})

/** The loaders each project type can be filtered by. */
const LOADER_TYPES = ['mod', 'modpack', 'shader'] as const

/** Category headers in the order Modrinth lists them; any other follows. */
const HEADER_ORDER = ['categories', 'features', 'performance impact', 'resolutions']

/** The filter sections the sidebar shows for a project type: version, loader, then categories. */
export const filterGroups = (
	intl: VIntl,
	projectType: string,
	tags: {
		readonly categories: ReadonlyArray<Category>
		readonly loaders: ReadonlyArray<Loader>
		readonly gameVersions: ReadonlyArray<GameVersion>
	},
): ReadonlyArray<FilterGroup> => {
	// Modrinth files a data pack's categories under mods.
	const categoryType = projectType === 'datapack' ? 'mod' : projectType
	const loaders = LOADER_TYPES.some((type) => type === projectType)
		? tags.loaders.filter((loader) => loader.supportedProjectTypes.includes(projectType))
		: []
	const headers = [
		...new Set(tags.categories.filter((c) => c.projectType === categoryType).map((c) => c.header)),
	].sort((a, b) => HEADER_ORDER.indexOf(a) - HEADER_ORDER.indexOf(b))
	return [
		{
			id: 'game_version',
			title: intl.formatMessage(messages.gameVersion),
			options: tags.gameVersions
				.filter((version) => version.versionType === 'release')
				.map((version) => ({
					id: version.version,
					label: version.version,
					icon: undefined,
					color: undefined,
				})),
		},
		...(loaders.length === 0
			? []
			: [
					{
						id: 'loader',
						title: intl.formatMessage(messages.loader),
						options: loaders.map((loader) => {
							const message = getLoaderMessage(loader.name)
							return {
								id: loader.name,
								label: message ? intl.formatMessage(message) : loader.name,
								icon: getLoaderIcon(loader.name),
								color: `var(--color-platform-${loader.name})`,
							}
						}),
					},
				]),
		...headers.map((header) => {
			const message = getCategoryHeaderMessage(header)
			return {
				id: `category:${header}`,
				title: message ? intl.formatMessage(message) : header,
				options: tags.categories
					.filter((c) => c.projectType === categoryType && c.header === header)
					.map((c) => {
						const label = getCategoryMessage(c.name)
						return {
							id: c.name,
							label: label ? intl.formatMessage(label) : c.name,
							icon: getCategoryIcon(c.name),
							color: undefined,
						}
					}),
			}
		}),
	]
}

/** Modrinth's search facets for the picked options: a group's options are alternatives. */
export const facetsOf = (selected: ReadonlyArray<FilterValue>): Array<Array<string>> => {
	const versions = selected
		.filter((s) => s.type === 'game_version')
		.map((s) => `versions:${s.option}`)
	const loaders = selected.filter((s) => s.type === 'loader').map((s) => `categories:${s.option}`)
	const categories = selected
		.filter((s) => s.type.startsWith('category:'))
		.map((s) => [`categories:${s.option}`])
	return [
		...(versions.length === 0 ? [] : [versions]),
		...(loaders.length === 0 ? [] : [loaders]),
		...categories,
	]
}

/** The label of a picked option, for its pill. */
export const optionLabel = (groups: ReadonlyArray<FilterGroup>, value: FilterValue) =>
	groups.find((g) => g.id === value.type)?.options.find((o) => o.id === value.option)?.label ??
	value.option

const buttonClass =
	'button-animation flex flex-col gap-1 px-3 py-3 w-full bg-transparent cursor-pointer border-none hover:bg-button-bg'

/**
 * One collapsible section of options. `locked` replaces the options with "provided by the
 * instance" and an unlock button. `summary` shows the picked options while it is closed.
 */
export const FilterSection = <M>(
	h: Html.H<M>,
	{
		intl,
		group,
		selected,
		open,
		locked,
		provided,
		onToggle,
		onOpened,
		onClosed,
		onUnlock,
	}: {
		readonly intl: VIntl
		readonly group: FilterGroup
		readonly selected: ReadonlyArray<string>
		readonly open: boolean
		readonly locked: boolean
		/** The label of the option a locked section is fixed to. */
		readonly provided?: string | undefined
		readonly onToggle: (option: string) => M
		readonly onOpened: M
		readonly onClosed: M
		readonly onUnlock: M
	},
) =>
	Accordion(h, {
		key: `filter:${group.id}`,
		props: {
			openByDefault: open,
			hasButton: true,
			class:
				'border-0 border-b border-solid border-(--brand-gradient-border) last:border-b-0 [&:first-child>button]:pt-4',
			buttonClass,
			contentClass: 'mt-2 mb-3',
		},
		onEmit: { OnOpen: () => onOpened, OnClose: () => onClosed },
		slots: {
			button: h.div
				.class('flex items-center gap-1 w-full text-contrast')
				.children(
					h.h3.class('text-base m-0').children(group.title),
					DropdownIcon(h).class(
						'ml-auto size-5 transition-transform duration-300 shrink-0 text-primary',
						open && 'rotate-180',
					),
				),
			summary:
				(locked && provided !== undefined) || (!open && selected.length > 0)
					? h.div.class('flex gap-1 flex-wrap').children(
							(locked ? [provided ?? ''] : selected).map((id) =>
								h.div
									.key(id)
									.class(
										'flex gap-1 text-xs bg-button-bg px-2 py-0.5 rounded-full font-bold text-secondary w-fit shrink-0 items-center',
									)
									.children(locked ? id : (group.options.find((o) => o.id === id)?.label ?? id)),
							),
						)
					: undefined,
			body: locked
				? h.div
						.class('flex flex-col gap-2 p-3 border-dashed border-2 rounded-2xl border-divider')
						.children(
							h.p
								.class('m-0 font-bold items-center')
								.children(
									intl.formatMessage(
										group.id === 'game_version'
											? messages.lockedGameVersion
											: messages.lockedLoader,
									),
								),
							h.p
								.class('m-0 text-secondary text-sm')
								.children(intl.formatMessage(messages.lockedDescription)),
							Button(h)
								.class('w-fit')
								.on('click', onUnlock)
								.children(LockOpenIcon(h), intl.formatMessage(messages.unlock)),
						)
				: h.div.class('ml-2 mr-3 flex flex-col gap-1').children(
						group.options.map((option) => {
							const included = selected.includes(option.id)
							return h.button
								.key(option.id)
								.attr('type', 'button')
								.class(
									'flex border-none cursor-pointer w-full min-w-0 items-center gap-2 truncate rounded-xl px-2 py-1 text-sm font-semibold transition-all hover:text-contrast active:scale-[0.98]',
									included
										? 'bg-brand-highlight text-contrast'
										: 'bg-transparent text-secondary hover:bg-button-bg',
								)
								.on('click', onToggle(option.id))
								.children(
									option.icon &&
										h.span
											.class('inline-flex items-center justify-center shrink-0 h-4 w-4')
											.style(option.color === undefined ? {} : { color: option.color })
											.children(option.icon(h).class('h-4 w-4')),
									h.span
										.class('truncate text-sm')
										.style(option.color === undefined ? {} : { color: option.color })
										.children(option.label),
									included && CheckIcon(h).class('ml-auto h-4 w-4 shrink-0'),
								)
						}),
					),
		},
	})

/** "Hide content already installed", for browsing into an instance. */
export const HideInstalled = <M>(
	h: Html.H<M>,
	{
		intl,
		label,
		value,
		onInput,
	}: {
		readonly intl: VIntl
		readonly label?: string | undefined
		readonly value: boolean
		readonly onInput: (value: boolean) => M
	},
) =>
	h.div
		.class(
			'flex flex-col gap-3 border-0 border-b border-solid p-4 border-(--brand-gradient-border)',
		)
		.children(
			h.label
				.class('flex cursor-pointer items-center justify-between gap-3 text-contrast font-medium')
				.children(
					label ?? intl.formatMessage(commonMessages.hideInstalledContentLabel),
					Toggle(h, { key: 'hide-installed', value, onInput, small: true }),
				),
		)
