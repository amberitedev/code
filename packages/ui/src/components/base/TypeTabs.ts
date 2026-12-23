import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { commonProjectTypeCategoryMessages } from '../../utils/common-messages.ts'
import { ToolbarTabs } from './ToolbarTabs.ts'

const messages = defineMessages({
	label: { id: 'content.page-layout.type-tabs.label', defaultMessage: 'Content types' },
})

export type TypeTab = keyof typeof commonProjectTypeCategoryMessages

/** Tabs picking the project type a list shows: Mods, Resource Packs and so on. */
export const TypeTabs = <M, T extends TypeTab>(
	h: Html.H<M>,
	{
		intl,
		key,
		types,
		value,
		onSelect,
		onHover,
		href,
		class: className,
	}: {
		readonly intl: VIntlFormatters
		readonly key?: string | undefined
		readonly types: ReadonlyArray<T>
		readonly value: T | null
		readonly onSelect?: ((type: T) => M) | undefined
		readonly onHover?: ((type: T) => M) | undefined
		/** Makes each tab a link, such as to that type's page in Discover. */
		readonly href?: ((type: T) => string) | undefined
		readonly class?: string | undefined
	},
) =>
	ToolbarTabs(h, {
		key,
		label: intl.formatMessage(messages.label),
		tabs: types.map((type) => ({
			value: type,
			label: intl.formatMessage(commonProjectTypeCategoryMessages[type]),
			href: href?.(type),
		})),
		value,
		onSelect,
		onHover,
		class: className,
	})
