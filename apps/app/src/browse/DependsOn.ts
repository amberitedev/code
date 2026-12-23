import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { MultiSelect } from '@amberite/ui/components/base/MultiSelect'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import {
	ProjectCombobox,
	type ProjectComboboxItem,
} from '@amberite/ui/components/project/ProjectCombobox'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import {
	DEPENDENCY_TYPES,
	DEPENDS_ON,
	type DependencyType,
	type FilterValue,
	parseDependencyOption,
} from './BrowseFilters.ts'

const messages = defineMessages({
	clear: { id: 'search.filter.dependent_project.clear', defaultMessage: 'Clear dependency filter' },
	searchContent: {
		id: 'search.filter.included_content.search_placeholder',
		defaultMessage: 'Search content...',
	},
	searchProject: {
		id: 'search.filter.dependent_project.search_placeholder',
		defaultMessage: 'Search for a project...',
	},
	exclude: { id: 'search.filter.included_content.exclude', defaultMessage: 'Exclude' },
	excluded: { id: 'search.filter.included_content.excluded', defaultMessage: 'Excluded' },
	remove: {
		id: 'search.filter.included_content.remove_project',
		defaultMessage: 'Remove {project}',
	},
	removeTooltip: {
		id: 'search.filter.included_content.remove_project.tooltip',
		defaultMessage: 'Remove project',
	},
	required: { id: 'search.filter.dependency_type.required', defaultMessage: 'Required' },
	optional: { id: 'search.filter.dependency_type.optional', defaultMessage: 'Optional' },
	embedded: { id: 'search.filter.dependency_type.embedded', defaultMessage: 'Embedded' },
	any: { id: 'search.filter.dependency_type.any', defaultMessage: 'Any dependency type' },
	requiredOrOptional: {
		id: 'search.filter.dependency_type.required_or_optional',
		defaultMessage: 'Required or optional',
	},
	requiredOrEmbedded: {
		id: 'search.filter.dependency_type.required_or_embedded',
		defaultMessage: 'Required or embedded',
	},
	optionalOrEmbedded: {
		id: 'search.filter.dependency_type.optional_or_embedded',
		defaultMessage: 'Optional or embedded',
	},
	loading: { id: 'project-combobox.loading', defaultMessage: 'Loading...' },
	noResults: { id: 'project-combobox.no-results', defaultMessage: 'No projects found' },
})

/** Waits for typing to pause; a newer keystroke cancels the wait. */
export class DependsOnDebounce extends Command.Service<DependsOnDebounce>()(
	'browse/DependsOnDebounce',
	{
		args: { text: Schema.String },
		mode: 'switch',
	},
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.sleep('250 millis')))
}

export interface DependencyProject {
	readonly title: string
	readonly iconUrl: string | null | undefined
}

/** What a set of dependency kinds reads as: "Required", "Required or optional", "Any dependency type". */
const typesLabel = (intl: VIntl, types: ReadonlyArray<DependencyType>) => {
	const has = (type: DependencyType) => types.includes(type)
	if (types.length === DEPENDENCY_TYPES.length) return intl.formatMessage(messages.any)
	if (has('required') && has('optional')) return intl.formatMessage(messages.requiredOrOptional)
	if (has('required') && has('embedded')) return intl.formatMessage(messages.requiredOrEmbedded)
	if (has('optional') && has('embedded')) return intl.formatMessage(messages.optionalOrEmbedded)
	return intl.formatMessage(
		messages[has('required') ? 'required' : has('optional') ? 'optional' : 'embedded'],
	)
}

/**
 * The body of the "Depends on" section: a modpack's "Included content" is a list of projects it
 * includes or leaves out; any other type picks one project and the kinds of dependency to match.
 */
export const DependsOn = <M>(
	h: Html.H<M>,
	{
		intl,
		modpack,
		selected,
		projects,
		open,
		text,
		results,
		draft,
		typesOpen,
		onOpenChange,
		onInput,
		onPick,
		onRemove,
		onToggleExcluded,
		onTypesOpenChange,
		onToggleType,
	}: {
		readonly intl: VIntl
		readonly modpack: boolean
		readonly selected: ReadonlyArray<FilterValue>
		readonly projects: ReadonlyMap<string, DependencyProject>
		readonly open: boolean
		readonly text: string
		/** Matches for `text`, without the picked ones; `undefined` while they load. */
		readonly results: ReadonlyArray<ProjectComboboxItem> | undefined
		/** The kinds ticked in the open menu. */
		readonly draft: ReadonlyArray<DependencyType>
		readonly typesOpen: boolean
		readonly onOpenChange: (open: boolean) => M
		readonly onInput: (text: string) => M
		readonly onPick: (id: string) => M
		readonly onRemove: (id: string) => M
		readonly onToggleExcluded: (id: string) => M
		readonly onTypesOpenChange: (open: boolean) => M
		readonly onToggleType: (type: DependencyType) => M
	},
) => {
	const picked = selected
		.filter((s) => s.type === DEPENDS_ON)
		.map((s) => ({ ...parseDependencyOption(s.option), negative: s.negative === true }))
	const combobox = (placeholder: string) =>
		ProjectCombobox(h, {
			key: 'depends-search',
			open,
			value: text,
			results,
			placeholder,
			loadingLabel: intl.formatMessage(messages.loading),
			noResultsLabel: intl.formatMessage(messages.noResults),
			onOpenChange,
			onInput,
			onPick,
		})
	if (modpack)
		return h.div.class('flex flex-col gap-3').children(
			combobox(intl.formatMessage(messages.searchContent)),
			picked.length > 0 &&
				h.div
					.key('included')
					.class('flex flex-col gap-1')
					.children(
						picked.map(({ projectId, negative }) => {
							const project = projects.get(projectId)
							return project === undefined
								? undefined
								: h.div
										.key(projectId)
										.class(
											'group flex min-w-0 items-center gap-2 rounded-xl px-1 pr-0 py-1 text-primary',
										)
										.children(
											project.iconUrl
												? h.img
														.attr('src', project.iconUrl)
														.attr('alt', project.title)
														.class('size-6 shrink-0 rounded-md object-cover')
												: PackageIcon(h).class('size-8 shrink-0 text-secondary'),
											h.span
												.class('min-w-0 flex-1 truncate font-medium text-contrast')
												.children(project.title),
											h.div.class('flex items-center gap-0.5').children(
												Tooltip(h, {
													key: `exclude:${projectId}`,
													text: intl.formatMessage(negative ? messages.excluded : messages.exclude),
													trigger: h.button
														.attr('type', 'button')
														.class(
															'flex shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 px-2 py-2 transition-all [@media(hover:hover)]:py-1',
															negative
																? 'text-red opacity-100 bg-highlight-red'
																: 'text-secondary [@media(hover:hover)]:opacity-0 group-hover:opacity-100 bg-transparent hover:bg-button-bg hover:text-red active:scale-[0.96]',
														)
														.on('click', onToggleExcluded(projectId))
														.children(BanIcon(h).class('size-4').attr('aria-hidden', 'true')),
												}),
												Tooltip(h, {
													key: `remove:${projectId}`,
													text: intl.formatMessage(messages.removeTooltip),
													trigger: h.button
														.attr('type', 'button')
														.attr(
															'aria-label',
															intl.formatMessage(messages.remove, { project: project.title }),
														)
														.class(
															'flex shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent px-2 py-2 text-secondary transition-all [@media(hover:hover)]:py-1 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 hover:bg-button-bg hover:text-contrast active:scale-[0.96]',
														)
														.on('click', onRemove(projectId))
														.children(XIcon(h).class('size-4').attr('aria-hidden', 'true')),
												}),
											),
										)
						}),
					),
		)
	const current = picked[0]
	const project = current === undefined ? undefined : projects.get(current.projectId)
	return h.div.class('flex flex-col gap-3').children(
		current === undefined || project === undefined
			? combobox(intl.formatMessage(messages.searchProject))
			: h.div
					.key('selected')
					.class('flex items-center gap-2 rounded-2xl bg-surface-2 p-2.5')
					.children(
						project.iconUrl
							? h.img
									.attr('src', project.iconUrl)
									.attr('alt', project.title)
									.class('size-12 shrink-0 rounded-xl object-cover')
							: PackageIcon(h).class('size-14 shrink-0 text-secondary'),
						h.div.class('min-w-0 flex-1').children(
							h.div.class('truncate text-base font-bold text-contrast').children(project.title),
							h.div.class('relative right-2.5').children(
								MultiSelect(h, {
									key: 'depends-types',
									open: typesOpen,
									minWidth: 220,
									options: DEPENDENCY_TYPES.map((value) => ({
										value,
										label: intl.formatMessage(messages[value]),
									})),
									selected: typesOpen ? draft : current.types,
									onOpenChange: onTypesOpenChange,
									onToggle: onToggleType,
									trigger: h.span
										.class('ml-2.5 flex select-none items-center gap-0.5 text-sm text-secondary')
										.children(
											typesLabel(intl, typesOpen ? draft : current.types),
											DropdownIcon(h).class(
												'size-4 transition-transform',
												typesOpen && 'rotate-180',
											),
										),
								}),
							),
						),
						IconButton(h, {
							label: intl.formatMessage(messages.clear),
							type: 'quiet',
							size: 'sm',
						})
							.class('ml-auto')
							.on('click', onRemove(current.projectId))
							.children(XIcon(h).attr('aria-hidden', 'true')),
					),
	)
}
