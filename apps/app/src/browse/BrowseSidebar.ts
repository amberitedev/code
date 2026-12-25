import { Accordion } from '@amberite/ui/components/base/Accordion'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { ChipOverflowList } from '@amberite/ui/components/browse/ChipOverflowList'
import { FilterChip, type FilterChipState } from '@amberite/ui/components/browse/FilterChip'
import { FilterSection } from '@amberite/ui/components/browse/FilterSection'
import { LockedFilter } from '@amberite/ui/components/browse/LockedFilter'
import { NestedFilterChips } from '@amberite/ui/components/browse/NestedFilterChips'
import { SearchableOptions } from '@amberite/ui/components/browse/SearchableOptions'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import * as Effect from 'effect/Effect'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import {
	type FilterGroup,
	type FilterValue,
	SERVER_ENVIRONMENTS,
	type ServerEnvironment,
} from './BrowseFilters.ts'

const messages = defineMessages({
	lockedBy: { id: 'browse.filters.locked-by', defaultMessage: 'Locked to match {name}' },
	mayNotRun: { id: 'browse.filters.may-not-run', defaultMessage: 'Results may not run in {name}' },
	advanced: { id: 'browse.filters.advanced', defaultMessage: 'Advanced' },
	savedNote: {
		id: 'browse.advanced-filters.persistence-note',
		defaultMessage: 'Saved between browse sessions',
	},
	syncInstance: { id: 'search.filter.locked.instance.sync', defaultMessage: 'Sync with instance' },
	syncServer: { id: 'search.filter.locked.server.sync', defaultMessage: 'Sync with server' },
	environment: { id: 'search.server-environment.title', defaultMessage: 'Environment' },
	playerAndServer: {
		id: 'search.server-environment.player-and-server',
		defaultMessage: 'Player and server',
	},
	playerOnly: { id: 'search.server-environment.player-only', defaultMessage: 'Player only' },
})

const ENVIRONMENT_LABELS = {
	server_and_player: messages.playerAndServer,
	server: commonMessages.serverOnlyLabel,
	player: messages.playerOnly,
} as const satisfies Record<ServerEnvironment, unknown>

/** How many chips show before "Show more". */
const QUICK_COUNT = 8
/** Fewer chips than this are never hidden. */
const MIN_HIDDEN_COUNT = 3

/** Brings a section that was just opened into view, once it has grown. */
export const RevealOpened = Mount.make('RevealOpenedFilters', {}, (section: HTMLElement) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const reveal = ({ target, propertyName }: TransitionEvent) => {
				if (
					propertyName === 'height' &&
					target instanceof Element &&
					target.classList.contains('collapsible-panel') &&
					section.querySelector('button')?.getAttribute('aria-expanded') === 'true'
				)
					section.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
			}
			section.addEventListener('transitionend', reveal)
			return reveal
		}),
		() => Effect.never,
		(reveal) => Effect.sync(() => section.removeEventListener('transitionend', reveal)),
	),
)

const note = <M>(h: Html.H<M>, icon: View.Content<M, never>, text: string, className?: string) =>
	h.p
		.class('m-0 flex gap-2 text-sm text-secondary opacity-80', className)
		.children(icon, h.span.children(text))

/** The filters beside the results, with what is picked in each. */
export const BrowseSidebar = <M>(
	h: Html.H<M>,
	{
		intl,
		groups,
		selected,
		provided,
		unlocked,
		target,
		toggles,
		environment,
		expanded,
		advancedOpen,
		project,
		onToggle,
		onChange,
		onToggleExpanded,
		onAdvancedOpen,
		onUnlock,
		onRelock,
	}: {
		readonly intl: VIntl
		readonly groups: ReadonlyArray<FilterGroup>
		readonly selected: ReadonlyArray<FilterValue>
		/** What `target` decides, until its section is `unlocked`. */
		readonly provided: ReadonlyArray<FilterValue>
		readonly unlocked: ReadonlyArray<string>
		/** The instance or server content is added to. */
		readonly target: { readonly name: string; readonly server: boolean } | undefined
		readonly toggles: ReadonlyArray<{
			readonly key: string
			readonly label: string
			readonly value: boolean
			readonly onInput: (value: boolean) => M
		}>
		/** Where content for a server runs, when it is asked for in place of the usual environments. */
		readonly environment:
			| {
					readonly value: ServerEnvironment | null
					readonly onPick: (value: ServerEnvironment) => M
			  }
			| undefined
		/** The sections showing all their chips. */
		readonly expanded: ReadonlyArray<string>
		readonly advancedOpen: boolean
		/** The body of the section that picks projects. */
		readonly project: View.Content<M, never>
		readonly onToggle: (type: string, option: string, negative: boolean) => M
		/** Everything a section has picked, in place of what it had. */
		readonly onChange: (type: string, options: ReadonlyArray<string>, negative: boolean) => M
		readonly onToggleExpanded: (type: string) => M
		readonly onAdvancedOpen: (open: boolean) => M
		readonly onUnlock: (type: string) => M
		readonly onRelock: (type: string) => M
	},
) => {
	const picksOf = (group: FilterGroup, negative: boolean) =>
		selected
			.filter((value) => value.type === group.id && (value.negative ?? false) === negative)
			.map((value) => value.option)
	const providedTo = (group: FilterGroup) =>
		provided.filter((value) => value.type === group.id).map((value) => value.option)
	const isLocked = (group: FilterGroup) =>
		providedTo(group).length > 0 && !unlocked.includes(group.id)

	const chips = (group: FilterGroup) => {
		const included = picksOf(group, false)
		const excluded = picksOf(group, true)
		const stateOf = (id: string): FilterChipState =>
			included.includes(id) ? 'included' : excluded.includes(id) ? 'excluded' : 'off'
		const options = group.options.map((option, index) => ({
			...option,
			state: stateOf(option.id),
			quick:
				group.defaults === undefined ? index < QUICK_COUNT : group.defaults.includes(option.id),
		}))
		const open = expanded.includes(group.id)
		const collapsible =
			options.filter((option) => !option.quick && option.state === 'off').length >= MIN_HIDDEN_COUNT
		const pinned = (option: (typeof options)[number]) =>
			!collapsible || option.quick || (!open && option.state !== 'off')
		const extra = options.filter((option) => !pinned(option))
		return ChipOverflowList(h, {
			intl,
			expanded: open,
			hiddenCount: extra.length,
			onToggle: onToggleExpanded(group.id),
			chips: [...options.filter(pinned), ...(open ? extra : [])].map((option) =>
				FilterChip(h, {
					key: option.id,
					intl,
					label: option.label,
					state: option.state,
					icon: option.icon,
					iconColor: option.color,
					// The icons only fit the wider sidebar.
					iconClass: group.id.includes('category') ? 'hidden @[20rem]:block' : undefined,
					onToggle: onToggle(group.id, option.id, option.state === 'excluded'),
					onExclude: group.modes === 'both' ? onToggle(group.id, option.id, true) : undefined,
				}),
			),
		})
	}

	const nested = (group: FilterGroup) => {
		const exclude = group.modes === 'exclude'
		return NestedFilterChips(h, {
			key: `nested:${group.id}`,
			props: {
				options: group.options.map(({ id, label, icon, subOptions }) => ({
					value: id,
					label,
					icon,
					options: subOptions?.map((option) => ({ value: option.id, label: option.label })),
				})),
				selected: picksOf(group, exclude),
				exclude,
			},
			onEmit: { Changed: ({ values }) => onChange(group.id, values, exclude) },
		})
	}

	const content = (group: FilterGroup) => {
		switch (group.kind) {
			case 'project':
				return project
			case 'nested':
				return nested(group)
			case 'select':
				return SearchableOptions(h, {
					key: `select:${group.id}`,
					props: {
						label: group.title,
						options: group.options.map(({ id, label, hidden = false }) => ({
							value: id,
							label,
							hidden,
						})),
						selected: picksOf(group, false),
						grid: group.grid,
					},
					onEmit: { Changed: ({ values }) => onChange(group.id, values, false) },
				})
			case 'chips':
				return chips(group)
		}
	}

	const section = (group: FilterGroup) => {
		const fixed = providedTo(group)
		if (isLocked(group))
			return FilterSection(h, {
				key: group.id,
				intl,
				label: group.title,
				content: LockedFilter(h, {
					intl,
					labels: fixed.map((id) => group.options.find((option) => option.id === id)?.label ?? id),
					lockedText: intl.formatMessage(messages.lockedBy, { name: target?.name ?? '' }),
					onUnlock: onUnlock(group.id),
				}),
			})
		const overridden = fixed.length > 0
		const picked = picksOf(group, false)
		const differs = picked.length !== fixed.length || fixed.some((id) => !picked.includes(id))
		const sync = intl.formatMessage(target?.server ? messages.syncServer : messages.syncInstance)
		return FilterSection(h, {
			key: group.id,
			intl,
			label: group.title,
			action: overridden
				? Tooltip(h, {
						key: `sync:${group.id}`,
						text: sync,
						trigger: IconButton(h, { label: sync, type: 'quiet', size: 'xs' })
							.class('-my-0.5')
							.on('click', onRelock(group.id))
							.children(RefreshCwIcon(h).attr('aria-hidden', 'true')),
					})
				: undefined,
			onClear:
				!overridden && selected.some((value) => value.type === group.id)
					? onChange(group.id, [], false)
					: undefined,
			content:
				overridden && differs && target !== undefined
					? h.div.children(
							note(
								h,
								TriangleAlertIcon(h)
									.class('mt-0.5 size-4 shrink-0 text-brand-orange')
									.attr('aria-hidden', 'true'),
								intl.formatMessage(messages.mayNotRun, { name: target.name }),
								'mb-2',
							),
							content(group),
						)
					: content(group),
		})
	}

	const advanced = (sections: ReadonlyArray<FilterGroup>) => {
		const badge = (negative: boolean) => {
			const count = sections.flatMap((group) => picksOf(group, negative)).length
			return (
				!advancedOpen &&
				count > 0 &&
				TagItem(h)
					.key(negative ? 'excluded' : 'included')
					.class(
						'!px-1.5 !py-0.5 !text-xs font-semibold tabular-nums',
						negative
							? '!border-brand-red !bg-highlight-red !text-brand-red'
							: '!border-brand !bg-brand-highlight !text-brand',
					)
					.children(String(count))
			)
		}
		return h.div
			.key('advanced')
			.onMount(RevealOpened({}))
			.children(
				Accordion(h, {
					key: 'advanced',
					props: {
						openByDefault: advancedOpen,
						hasButton: true,
						class: 'px-4 py-2',
						buttonClass:
							'group flex w-full cursor-pointer flex-col border-none bg-transparent p-0 text-left',
						contentClass: 'flex flex-col gap-3 pt-2',
					},
					onEmit: { OnOpen: () => onAdvancedOpen(true), OnClose: () => onAdvancedOpen(false) },
					slots: {
						button: h.div
							.class('flex w-full items-center gap-1 text-contrast')
							.children(
								h.h3
									.class(
										'm-0 flex min-w-0 flex-1 items-center gap-1.5 text-base font-semibold text-contrast',
									)
									.children(
										h.span.class('truncate').children(intl.formatMessage(messages.advanced)),
										h.span
											.class('relative flex items-center gap-1')
											.children(badge(false), badge(true)),
									),
								DropdownIcon(h).class(
									'ml-auto size-5 shrink-0 text-primary transition-transform duration-300 group-hover:text-contrast',
									advancedOpen && 'rotate-180',
								),
							),
						body: h.div.class('contents').children(
							sections.map((group) =>
								h.div
									.key(group.id)
									.class('flex flex-col gap-2')
									.children(
										h.h4.class('m-0 text-sm font-semibold text-secondary').children(group.title),
										group.id === 'advanced' &&
											note(
												h,
												InfoIcon(h).class('mt-0.5 size-4 shrink-0').attr('aria-hidden', 'true'),
												intl.formatMessage(messages.savedNote),
											),
										content(group),
									),
							),
						),
					},
				}),
			)
	}

	const parts = (['compatibility', 'content', 'advanced'] as const).flatMap((part) => {
		const sections = groups.filter(
			(group) =>
				group.part === part &&
				(isLocked(group) || group.options.length > 0 || group.kind === 'project'),
		)
		return sections.length === 0
			? []
			: [
					{
						key: part as string,
						body: part === 'advanced' ? [advanced(sections)] : sections.map(section),
					},
				]
	})
	const lead = [
		toggles.length > 0 &&
			h.div
				.key('toggles')
				.class('flex flex-col gap-2 px-4 py-2')
				.children(
					toggles.map(({ key, label, value, onInput }) =>
						h.label
							.key(key)
							.class(
								'flex h-6 cursor-pointer items-center justify-between gap-3 text-base font-semibold text-contrast',
							)
							.children(label, Toggle(h, { key, value, onInput })),
					),
				),
		environment !== undefined &&
			FilterSection(h, {
				key: 'server-environment',
				intl,
				label: intl.formatMessage(messages.environment),
				content: h.div
					.attr('role', 'radiogroup')
					.attr('aria-label', intl.formatMessage(messages.environment))
					.class('flex flex-wrap gap-1.5')
					.children(
						SERVER_ENVIRONMENTS.map((value) =>
							FilterChip(h, {
								key: value,
								intl,
								label: intl.formatMessage(ENVIRONMENT_LABELS[value]),
								state: environment.value === value ? 'included' : 'off',
								onToggle: environment.onPick(value),
							}).attrs({
								role: 'radio',
								'aria-checked': environment.value === value ? 'true' : 'false',
								'aria-pressed': undefined,
							}),
						),
					),
			}),
	].filter((part) => part !== false)
	return h.div.class('@container flex flex-col pb-2 pt-1').children(
		lead,
		parts.map(({ key, body }, index) =>
			h.div
				.key(key)
				.class('contents')
				.children(
					(index > 0 || (lead.length > 0 && key !== 'compatibility')) &&
						h.div.class('mx-4 my-2 border-0 border-t border-solid border-surface-5'),
					body,
				),
		),
	)
}
