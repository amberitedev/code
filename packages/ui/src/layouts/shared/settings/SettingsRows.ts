import { Toggle } from '../../../components/base/Toggle.ts'
import { HoverTip } from '../../../components/floating/HoverTip.ts'
import { InfoTip } from '../../../components/floating/InfoTip.ts'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

// The rows inside a settings `TabbedModal`. The App's settings put a `SettingsRow` per setting in
// `SettingsCard`s; an instance's and a server's settings use the rows Modrinth's pages draw.

/** One child or a list of them, as `.children` takes. */
type Kids<M, R> = View.Content<M, R> | string | false | View.Children<M, R>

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

/** A titled card with a line between its children, which pad themselves as `SettingsRow` does. */
export const SettingsCard = <M, R = never>(
	h: Html.H<M>,
	{
		title,
		info,
		children,
	}: {
		readonly title?: string | undefined
		/** Explains the title behind an icon. */
		readonly info?: string | undefined
		readonly children: Kids<M, R>
	},
) =>
	h.section
		.class('flex flex-col gap-2.5')
		.children(
			title !== undefined &&
				h.div
					.class('flex items-center gap-1.5 px-1')
					.children(
						h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
						info !== undefined && InfoTip(h, { key: 'info', text: info }),
					),
			h.div
				.class(
					'card-surface border-surface-5 shadow-none [&>*]:border-0 [&>*]:border-solid [&>*]:border-surface-5 [&>*+*]:border-t',
				)
				.children(children),
		)

/** A longer description moves behind the info icon, so that a row stays one or two lines. */
const INLINE_DESCRIPTION_MAX = 120

/**
 * One setting in a `SettingsCard`: its name with the description right after it, `control` on the
 * right and `children` across the row below. `info` explains the name behind an icon, and so does a
 * long description. The settings' search finds the row by `id`, and a control can take its name from
 * `${id}-label`.
 */
export const SettingsRow = <M, R = never>(
	h: Html.H<M>,
	{
		id,
		title,
		description,
		info,
		control,
		children,
	}: {
		readonly id: string
		readonly title: string
		readonly description?: Kids<M, R> | undefined
		readonly info?: string | undefined
		readonly control?: Kids<M, R> | undefined
		readonly children?: Kids<M, R> | undefined
	},
) => {
	const folds =
		info === undefined &&
		typeof description === 'string' &&
		description.length > INLINE_DESCRIPTION_MAX
	const tip = folds ? description : info
	return h.div
		.attr('data-setting', id)
		.class('flex flex-col gap-3 px-4 py-3.5')
		.children(
			h.div
				.class('flex flex-wrap items-center justify-between gap-x-6 gap-y-3')
				.children(
					h.div
						.class('min-w-0 flex-[1_1_12rem] text-base leading-snug text-secondary')
						.children(
							h.h3
								.id(`${id}-label`)
								.class('m-0 mr-2 inline text-lg font-semibold text-contrast')
								.children(title),
							tip !== undefined &&
								h.span
									.class('mr-2 inline-flex align-[-0.15em]')
									.children(InfoTip(h, { key: `${id}-info`, text: tip })),
							!folds && description,
						),
					control !== undefined && h.div.class('max-w-full shrink-0').children(control),
				),
			children,
		)
}
