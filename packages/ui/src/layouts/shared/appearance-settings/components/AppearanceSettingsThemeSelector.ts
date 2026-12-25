import MoonIcon from '@modrinth/assets/icons/moon.svg?view'
import RadioButtonCheckedIcon from '@modrinth/assets/icons/radio-button-checked.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import SunIcon from '@modrinth/assets/icons/sun.svg?view'
import type { Html } from 'effect/ui/html'

import { HoverTip } from '../../../../components/floating/HoverTip.ts'
import { defineMessages, type VIntl } from '../../../../composables/i18n.ts'

const themeLabels = defineMessages({
	system: { id: 'settings.display.theme.system', defaultMessage: 'Sync with system' },
	light: { id: 'settings.display.theme.light', defaultMessage: 'Light' },
	dark: { id: 'settings.display.theme.dark', defaultMessage: 'Dark' },
	oled: { id: 'settings.display.theme.oled', defaultMessage: 'OLED' },
	cocoa: { id: 'settings.display.theme.cocoa', defaultMessage: 'Cocoa' },
	retro: { id: 'settings.display.theme.retro', defaultMessage: 'Retro' },
})

const themeTooltips = defineMessages({
	preferredLight: {
		id: 'settings.display.theme.preferred-light-theme',
		defaultMessage: 'Preferred light theme',
	},
	preferredDark: {
		id: 'settings.display.theme.preferred-dark-theme',
		defaultMessage: 'Preferred dark theme',
	},
})

type ThemeName = keyof typeof themeLabels

/**
 * Modrinth's color theme picker: a card per theme, drawn in that theme's own colors. `system`
 * previews `systemTheme`; a sun marks the light theme and a moon the preferred dark one.
 */
export const AppearanceSettingsThemeSelector = <M, T extends ThemeName>(
	h: Html.H<M>,
	{
		intl,
		label,
		value,
		options,
		systemTheme,
		preferredDarkTheme,
		onPick,
	}: {
		readonly intl: VIntl
		readonly label: string
		readonly value: T
		readonly options: ReadonlyArray<T>
		readonly systemTheme: Exclude<ThemeName, 'system'>
		readonly preferredDarkTheme: Exclude<ThemeName, 'system'>
		readonly onPick: (theme: T) => M
	},
) =>
	h.div
		.attrs({ role: 'group', 'aria-label': label })
		.class('grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-[var(--gap-lg)]')
		.children(
			options.map((option) => {
				const selected = option === value
				const preview = option === 'system' ? systemTheme : option
				return h.button
					.key(option)
					.attrs({ type: 'button', 'aria-pressed': selected ? 'true' : 'false' })
					.class(
						'preview-radio cursor-pointer transition-[filter,transform] hover:brightness-(--hover-brightness) focus-visible:brightness-(--hover-brightness) active:scale-95',
						selected && 'selected',
					)
					.on('click', onPick(option))
					.children(
						h.div
							.attr('aria-hidden', 'true')
							.class('preview', `${preview}-mode`)
							.children(
								h.div
									.class(
										'example-card grid grid-cols-[auto_1fr] gap-2 rounded-lg border border-solid border-surface-4 bg-surface-3',
									)
									.children(
										h.div.class('row-span-2 size-8 rounded-[var(--radius-sm)] bg-button-bg'),
										h.div.class('h-2 w-full rounded-[var(--radius-sm)] bg-[var(--color-base)]'),
										h.div.class('h-2 w-3/5 rounded-[var(--radius-sm)] bg-[var(--color-secondary)]'),
									),
							),
						h.div
							.class('label')
							.children(
								(selected ? RadioButtonCheckedIcon : RadioButtonIcon)(h)
									.class('radio shrink-0')
									.attr('aria-hidden', 'true'),
								intl.formatMessage(themeLabels[option]),
								option === 'light'
									? HoverTip(h, {
											key: 'preferred-light',
											text: intl.formatMessage(themeTooltips.preferredLight),
											labelled: false,
											class: 'theme-icon shrink-0',
											trigger: SunIcon(h).attr('aria-hidden', 'true'),
										})
									: option === preferredDarkTheme &&
											HoverTip(h, {
												key: 'preferred-dark',
												text: intl.formatMessage(themeTooltips.preferredDark),
												labelled: false,
												class: 'theme-icon shrink-0',
												trigger: MoonIcon(h).attr('aria-hidden', 'true'),
											}),
							),
					)
			}),
		)
