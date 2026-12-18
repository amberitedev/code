import { Toggle } from '@amberite/effect-ui/components/base/Toggle'
import { AppearanceSettingRow } from '@amberite/effect-ui/layouts/shared/appearance-settings/components/AppearanceSettingRow'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/** One child or a list of them, as `.children` takes. */
type Kids<M, R> = View.Content<M, R> | string | false | View.Children<M, R>

/** A titled group of rows. Every group but the first has a divider above it. */
export const section = <M, R = never>(
	h: Html.H<M>,
	{
		title,
		first = false,
		children,
	}: {
		readonly title?: string
		readonly first?: boolean
		readonly children: Kids<M, R>
	},
) =>
	h.section
		.class(!first && 'mt-8 border-0 border-t border-solid border-divider pt-6')
		.children(
			title !== undefined && h.h2.class('m-0 text-xl font-semibold text-contrast').children(title),
			h.div.class('flex flex-col gap-6', title !== undefined && 'mt-4').children(children),
		)

/** A setting with a switch on the right. `tooltip` explains why it is off and disabled. */
export const toggleRow = <M>(
	h: Html.H<M>,
	{
		id,
		title,
		description,
		value,
		onInput,
		tooltip,
	}: {
		readonly id: string
		readonly title: string
		readonly description?: string
		readonly value: boolean
		readonly onInput: (value: boolean) => M
		readonly tooltip?: string | undefined
	},
) =>
	AppearanceSettingRow(h, {
		controlId: id,
		title,
		description: description ?? '',
		headingLevel: 3,
		control: () => {
			const toggle = Toggle(h, {
				id,
				label: title,
				value: tooltip === undefined && value,
				disabled: tooltip !== undefined,
				onInput,
			})
			return h.span.class('inline-flex').attr('title', tooltip).children(toggle)
		},
	})

/** A setting with its control under the title and the description under the control. */
export const fieldRow = <M, R = never>(
	h: Html.H<M>,
	{
		title,
		description,
		control,
	}: {
		readonly title: string
		readonly description?: string
		readonly control: Kids<M, R>
	},
) =>
	h.div
		.class('flex flex-col gap-2.5')
		.children(
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
			control,
			description !== undefined &&
				h.p.class('m-0 leading-tight text-secondary').children(description),
		)
