import { Toggle } from '@amberite/ui/components/base/Toggle'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import type { Html } from 'effect/ui/html'

/** A setting that is on or off. With `unavailable` it is off and disabled, and hovering says why. */
export const switchRow = <M>(
	h: Html.H<M>,
	{
		id,
		title,
		description,
		info,
		value,
		unavailable,
		onInput,
	}: {
		readonly id: string
		readonly title: string
		readonly description?: string | undefined
		readonly info?: string | undefined
		readonly value: boolean
		readonly unavailable?: string | undefined
		readonly onInput: (value: boolean) => M
	},
) =>
	SettingsRow(h, {
		id,
		title,
		description,
		info,
		control: HoverTip(h, {
			key: `${id}-unavailable`,
			text: unavailable,
			labelled: false,
			delay: 0,
			trigger: Toggle(h, {
				id,
				label: title,
				value: unavailable === undefined && value,
				disabled: unavailable !== undefined,
				onInput,
			}),
		}),
	})
