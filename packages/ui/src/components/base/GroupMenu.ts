import ListTreeIcon from '@modrinth/assets/icons/list-tree.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { SelectMenu, type SelectMenuOptions } from './SelectMenu.ts'

const messages = defineMessages({
	groupBy: { id: 'group-menu.label', defaultMessage: 'Group by' },
})

/** The menu picking how a list is grouped. */
export const GroupMenu = <M, V extends string>(
	h: Html.H<M>,
	{
		intl,
		...options
	}: Pick<SelectMenuOptions<M, V>, 'key' | 'options' | 'value' | 'onSelect'> & {
		readonly intl: VIntlFormatters
	},
) => SelectMenu(h, { ...options, icon: ListTreeIcon, label: intl.formatMessage(messages.groupBy) })
