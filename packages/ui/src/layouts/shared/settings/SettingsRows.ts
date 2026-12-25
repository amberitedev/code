import { Toggle } from '../../../components/base/Toggle.ts'
import { HoverTip } from '../../../components/floating/HoverTip.ts'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

// The rows inside a settings `TabbedModal`, as Modrinth's settings pages draw them. The App's
// settings and an instance's settings both use them, so the two dialogs read alike.

/** One child or a list of them, as `.children` takes. */
type Kids<M, R> = View.Content<M, R> | string | false | View.Children<M, R>

/**
 * A titled group of rows, with a divider above it unless `divider` is false. The group under a
 * `SettingsSyncHeader` has no divider and takes `.class('mt-6')`.
 */
export const SettingsSection = <M, R = never>(
	h: Html.H<M>,
	{
		title,
		divider = true,
		children,
	}: {
		readonly title?: string
		readonly divider?: boolean
		readonly children: Kids<M, R>
	},
) =>
	h.section
		.class(divider && 'mt-8 border-0 border-t border-solid border-divider pt-6')
		.children(
			title !== undefined && h.h2.class('m-0 text-xl font-semibold text-contrast').children(title),
			h.div.class('flex flex-col gap-6', title !== undefined && 'mt-4').children(children),
		)

/** The "Sync ... across devices" row at the top of a tab, with a divider under it. */
export const SettingsSyncHeader = <M, R = never>(h: Html.H<M>, row: View.Content<M, R>) =>
	h.section.class('border-0 border-b border-solid border-divider pb-6').children(row)

/**
 * A setting with a switch on the right. `tooltip` explains why it is off and disabled; `muted`
 * greys the description, as the sync and appearance rows have it.
 */
export const SettingsToggleRow = <M>(
	h: Html.H<M>,
	{
		id,
		title,
		description,
		value,
		onInput,
		tooltip,
		muted = false,
		heading = 'h3',
	}: {
		readonly id: string
		readonly title: string
		readonly description?: string
		readonly value: boolean
		readonly onInput: (value: boolean) => M
		readonly tooltip?: string | undefined
		readonly muted?: boolean
		readonly heading?: 'h2' | 'h3'
	},
) => {
	const labelId = `${id}-label`
	const toggle = Toggle(h, {
		id,
		label: title,
		value: tooltip === undefined && value,
		disabled: tooltip !== undefined,
		onInput,
	})
	return h.div
		.class('flex items-center justify-between gap-4')
		.children(
			h.div.children(
				h[heading].id(labelId).class('m-0 text-lg font-semibold text-contrast').children(title),
				description !== undefined &&
					h.p.class('m-0 mt-1', muted && 'text-secondary').children(description),
			),
			tooltip === undefined
				? toggle
				: HoverTip(h, { key: `${id}-tooltip`, text: tooltip, labelled: false, trigger: toggle }),
		)
}

/** A setting with its control under the title and the description under the control. */
export const SettingsFieldRow = <M, R = never>(
	h: Html.H<M>,
	{
		title,
		description,
		control,
		muted = false,
		tight = true,
	}: {
		readonly title: string
		readonly description?: string
		readonly control: Kids<M, R>
		readonly muted?: boolean
		/** Sets the description's lines closer. */
		readonly tight?: boolean
	},
) =>
	h.div
		.class('flex flex-col gap-2.5')
		.children(
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
			control,
			description !== undefined &&
				h.p.class('m-0', tight && 'leading-tight', muted && 'text-secondary').children(description),
		)
