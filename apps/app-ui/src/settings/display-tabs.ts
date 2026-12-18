import {
	type AppTheme,
	type ClientSettings,
	QUICK_INSTANCES_MAX,
} from '@amberite/contracts/settings'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { IntlFormatted } from '@amberite/effect-ui/components/base/IntlFormatted'
import { Toggle } from '@amberite/effect-ui/components/base/Toggle'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { defineMessages, LOCALES, type VIntl } from '@amberite/effect-ui/composables/i18n'
import {
	commonSettingsMessages,
	languageSelectorMessages,
} from '@amberite/effect-ui/utils/common-messages'
import RadioButtonCheckedIcon from '@modrinth/assets/icons/radio-button-checked.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { Html } from 'effect/ui/html'

import { HiddenInstancesSettings } from '../playing/components/HiddenInstances.ts'
import { SettingsMessage } from './message.ts'
import { fieldRow, section, toggleRow } from './rows.ts'

export interface DisplayContext {
	readonly intl: VIntl
	readonly client: ClientSettings
	/** What the App shows, which follows `client.theme` on this device. */
	readonly theme: AppTheme
	readonly signedIn: boolean
}

type ClientFlag = {
	readonly [Key in keyof ClientSettings]: ClientSettings[Key] extends boolean ? Key : never
}[keyof ClientSettings]

const set = (client: ClientSettings, patch: Partial<ClientSettings>) =>
	SettingsMessage.ChangedClient({ settings: { ...client, ...patch } })

const flagRow = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: DisplayContext,
	key: ClientFlag,
	title: { readonly id: string; readonly defaultMessage: string },
	description?: { readonly id: string; readonly defaultMessage: string },
) =>
	toggleRow(h, {
		id: key,
		title: intl.formatMessage(title),
		...(description === undefined ? {} : { description: intl.formatMessage(description) }),
		value: client[key],
		onInput: (value) => set(client, { [key]: value }),
	})

/** "Sync ... across devices", which needs a Modrinth account. */
const syncRow = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	key: 'syncThemeAcrossDevices' | 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices',
	title: string,
	description: string,
	signedOutTooltip: string,
) =>
	toggleRow(h, {
		id: key,
		title,
		description,
		value: context.client[key],
		tooltip: context.signedIn ? undefined : signedOutTooltip,
		onInput: (value) => set(context.client, { [key]: value }),
	})

const appearanceMessages = defineMessages({
	colorThemeTitle: { id: 'settings.display.theme.title', defaultMessage: 'Color theme' },
	colorThemeDescription: {
		id: 'settings.display.theme.description',
		defaultMessage: 'Select your preferred color theme.',
	},
	syncTitle: {
		id: 'settings.display.theme.sync-across-devices',
		defaultMessage: 'Sync theme across devices',
	},
	syncDescription: {
		id: 'settings.display.theme.sync-across-devices.description',
		defaultMessage:
			"Use this theme everywhere you're signed in. Turn this off to keep a separate theme on this device.",
	},
	syncSignedOut: {
		id: 'settings.display.theme.sync-across-devices.sign-in-tooltip',
		defaultMessage: 'Sign into Modrinth to sync theme',
	},
	advancedRenderingTitle: {
		id: 'settings.display.sidebar.advanced-rendering.title',
		defaultMessage: 'Advanced rendering',
	},
	advancedRenderingDescription: {
		id: 'settings.display.sidebar.advanced-rendering.description',
		defaultMessage:
			'Enables advanced rendering such as blur effects that may cause performance issues without hardware-accelerated rendering.',
	},
	nativeDecorationsTitle: {
		id: 'app.appearance-settings.native-decorations.title',
		defaultMessage: 'System window frame',
	},
	nativeDecorationsDescription: {
		id: 'app.appearance-settings.native-decorations.description',
		defaultMessage:
			"Use your operating system's title bar and window controls. Requires an app restart.",
	},
	system: { id: 'settings.display.theme.system', defaultMessage: 'Sync with system' },
	light: { id: 'settings.display.theme.light', defaultMessage: 'Light' },
	dark: { id: 'settings.display.theme.dark', defaultMessage: 'Dark' },
	oled: { id: 'settings.display.theme.oled', defaultMessage: 'OLED' },
	cocoa: { id: 'settings.display.theme.cocoa', defaultMessage: 'Cocoa' },
	retro: { id: 'settings.display.theme.retro', defaultMessage: 'Retro' },
})

const THEMES: ReadonlyArray<AppTheme> = ['system', 'light', 'dark', 'oled', 'cocoa', 'retro']

/** A theme's look, drawn in its own colors: `system` previews the light theme. */
const themePreview = (h: Html.H<SettingsMessage>, theme: AppTheme) =>
	h.div
		.attr('aria-hidden', 'true')
		.class(`${theme === 'system' ? 'light' : theme}-mode`, 'rounded-t-xl bg-surface-1 p-4')
		.children(
			h.div
				.class(
					'grid grid-cols-[auto_1fr] gap-2 rounded-lg border border-solid border-surface-4 bg-surface-3 p-4',
				)
				.children(
					h.div.class('row-span-2 size-8 rounded-sm bg-button-bg'),
					h.div.class('h-2 w-full rounded-sm bg-[var(--color-base)]'),
					h.div.class('h-2 w-3/5 rounded-sm bg-[var(--color-secondary)]'),
				),
		)

export const AppearanceTab = (h: Html.H<SettingsMessage>, context: DisplayContext) => {
	const { intl, theme } = context
	return h.div.children(
		section(h, {
			first: true,
			children: [
				h.div
					.class('flex flex-col gap-1')
					.children(
						h.h2
							.class('m-0 text-xl font-semibold text-contrast')
							.children(intl.formatMessage(appearanceMessages.colorThemeTitle)),
						h.p
							.class('m-0 text-secondary')
							.children(intl.formatMessage(appearanceMessages.colorThemeDescription)),
					),
				h.div
					.attrs({
						role: 'group',
						'aria-label': intl.formatMessage(appearanceMessages.colorThemeTitle),
					})
					.class('grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-4')
					.children(
						THEMES.map((option) => {
							const selected = option === theme
							return h.button
								.key(option)
								.attrs({ type: 'button', 'aria-pressed': selected ? 'true' : 'false' })
								.class(
									'cursor-pointer overflow-hidden rounded-xl border-2 border-solid bg-button-bg p-0 text-left transition-colors',
									selected ? 'border-brand' : 'border-transparent hover:border-surface-5',
								)
								.on('click', SettingsMessage.PickedTheme({ theme: option }))
								.children(
									themePreview(h, option),
									h.div
										.class('flex items-center gap-2 px-4 py-3 font-semibold text-contrast')
										.children(
											(selected ? RadioButtonCheckedIcon : RadioButtonIcon)(h).class(
												'size-5 shrink-0',
												selected && 'text-brand',
											),
											intl.formatMessage(appearanceMessages[option]),
										),
								)
						}),
					),
				syncRow(
					h,
					context,
					'syncThemeAcrossDevices',
					intl.formatMessage(appearanceMessages.syncTitle),
					intl.formatMessage(appearanceMessages.syncDescription),
					intl.formatMessage(appearanceMessages.syncSignedOut),
				),
			],
		}),
		section(h, {
			children: [
				flagRow(
					h,
					context,
					'advancedRendering',
					appearanceMessages.advancedRenderingTitle,
					appearanceMessages.advancedRenderingDescription,
				),
				flagRow(
					h,
					context,
					'nativeDecorations',
					appearanceMessages.nativeDecorationsTitle,
					appearanceMessages.nativeDecorationsDescription,
				),
			],
		}),
	)
}

const featuresMessages = defineMessages({
	syncTitle: {
		id: 'app.features-settings.sync-across-devices.title',
		defaultMessage: 'Sync features across devices',
	},
	syncDescription: {
		id: 'app.features-settings.sync-across-devices.description',
		defaultMessage:
			"Use these feature settings everywhere you're signed in. Turn this off to keep separate settings on this device.",
	},
	syncSignedOut: {
		id: 'app.features-settings.sync-across-devices.signed-out-tooltip',
		defaultMessage: 'Sign into a Modrinth account to sync settings.',
	},
	instancePages: { id: 'app.features-settings.instance-pages.title', defaultMessage: 'Instances' },
	showWorldsTab: {
		id: 'app.features-settings.show-worlds-tab.title',
		defaultMessage: 'Show Worlds tab in instances',
	},
	showFilesTab: {
		id: 'app.features-settings.show-files-tab.title',
		defaultMessage: 'Show Files tab in instances',
	},
	showScreenshotsTab: {
		id: 'app.features-settings.show-screenshots-tab.title',
		defaultMessage: 'Show Screenshots tab in instances',
	},
	sidebar: { id: 'app.features-settings.sidebar.title', defaultMessage: 'Sidebar' },
	showSkinSelector: {
		id: 'app.features-settings.show-skin-selector.title',
		defaultMessage: 'Show skin selector in sidebar',
	},
	showSkinSelectorDescription: {
		id: 'app.features-settings.show-skin-selector.description',
		defaultMessage: 'Show a button in the left sidebar to open the skin selector.',
	},
	showGettingStarted: {
		id: 'app.features-settings.show-getting-started.title',
		defaultMessage: 'Show Getting started checklist',
	},
	showGettingStartedDescription: {
		id: 'app.features-settings.show-getting-started.description',
		defaultMessage: 'Show the remaining setup steps at the top of the left sidebar.',
	},
	quickInstances: {
		id: 'app.features-settings.quick-instances.title',
		defaultMessage: 'Quick instances in sidebar',
	},
	quickInstancesDescription: {
		id: 'app.features-settings.quick-instances.description',
		defaultMessage:
			'Choose the maximum number of recent instances shown in the left sidebar. You can also adjust this by dragging the divider.',
	},
	playPage: { id: 'app.features-settings.play-page.title', defaultMessage: 'Play page' },
	showJumpIn: {
		id: 'app.features-settings.show-jump-in.title',
		defaultMessage: 'Show Jump in section',
	},
	showJumpInDescription: {
		id: 'app.features-settings.show-jump-in.description',
		defaultMessage: 'Show recently played worlds and instances at the top of the Play page.',
	},
})

export const FeaturesTab = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	{ checklistShown }: { readonly checklistShown: boolean },
) => {
	const { intl } = context
	return h.div.children(
		section(h, {
			first: true,
			children: syncRow(
				h,
				context,
				'syncFeaturesAcrossDevices',
				intl.formatMessage(featuresMessages.syncTitle),
				intl.formatMessage(featuresMessages.syncDescription),
				intl.formatMessage(featuresMessages.syncSignedOut),
			),
		}),
		section(h, {
			title: intl.formatMessage(featuresMessages.instancePages),
			children: [
				flagRow(h, context, 'showWorldsTabInInstances', featuresMessages.showWorldsTab),
				flagRow(h, context, 'showFilesTabInInstances', featuresMessages.showFilesTab),
				flagRow(h, context, 'showScreenshotsTabInInstances', featuresMessages.showScreenshotsTab),
			],
		}),
		section(h, {
			title: intl.formatMessage(featuresMessages.sidebar),
			children: [
				flagRow(
					h,
					context,
					'showSkinSelectorInSidebar',
					featuresMessages.showSkinSelector,
					featuresMessages.showSkinSelectorDescription,
				),
				toggleRow(h, {
					id: 'show-getting-started',
					title: intl.formatMessage(featuresMessages.showGettingStarted),
					description: intl.formatMessage(featuresMessages.showGettingStartedDescription),
					value: checklistShown,
					onInput: (shown) => SettingsMessage.ToggledChecklist({ shown }),
				}),
				fieldRow(h, {
					title: intl.formatMessage(featuresMessages.quickInstances),
					description: intl.formatMessage(featuresMessages.quickInstancesDescription),
					control: h.div.class('flex items-center gap-4 text-secondary tabular-nums').children(
						h.span.children('0'),
						// Saves when released, as dragging the rail's divider does.
						h.input
							.attrs({
								type: 'range',
								min: '0',
								max: String(QUICK_INSTANCES_MAX),
								step: '1',
								'aria-label': intl.formatMessage(featuresMessages.quickInstances),
							})
							.prop('value', String(context.client.quickInstanceCount))
							.class(
								'h-5! min-h-0! min-w-0 flex-1 cursor-pointer appearance-auto! bg-transparent! p-0! shadow-none! accent-brand',
							)
							.on('change', ({ value }) =>
								set(context.client, { quickInstanceCount: Number(value) }),
							),
						h.span.children(String(QUICK_INSTANCES_MAX)),
						h.span
							.class('w-6 text-right font-semibold text-contrast')
							.children(String(context.client.quickInstanceCount)),
					),
				}),
			],
		}),
		section(h, {
			title: intl.formatMessage(featuresMessages.playPage),
			children: flagRow(
				h,
				context,
				'showJumpIn',
				featuresMessages.showJumpIn,
				featuresMessages.showJumpInDescription,
			),
		}),
	)
}

const behaviorMessages = defineMessages({
	syncTitle: {
		id: 'app.behavior-settings.sync-across-devices.title',
		defaultMessage: 'Sync behavior across devices',
	},
	syncDescription: {
		id: 'app.behavior-settings.sync-across-devices.description',
		defaultMessage:
			"Use these behavior settings everywhere you're signed in. Turn this off to keep separate settings on this device.",
	},
	syncSignedOut: {
		id: 'app.behavior-settings.sync-across-devices.signed-out-tooltip',
		defaultMessage: 'Sign into a Modrinth account to sync settings.',
	},
	startupAndNavigation: {
		id: 'app.behavior-settings.startup-and-navigation.title',
		defaultMessage: 'Startup and navigation',
	},
	content: { id: 'app.behavior-settings.content.title', defaultMessage: 'Home and content' },
	confirmations: {
		id: 'app.behavior-settings.confirmations.title',
		defaultMessage: 'Confirmations',
	},
	minimizeLauncher: {
		id: 'app.appearance-settings.minimize-launcher.title',
		defaultMessage: 'Minimize app',
	},
	minimizeLauncherDescription: {
		id: 'app.appearance-settings.minimize-launcher.description',
		defaultMessage: 'Minimize Amberite when Minecraft starts.',
	},
	refocusOnGameClose: {
		id: 'app.behavior-settings.refocus-on-game-close.title',
		defaultMessage: 'Refocus app when Minecraft closes',
	},
	refocusOnGameCloseDescription: {
		id: 'app.behavior-settings.refocus-on-game-close.description',
		defaultMessage: 'Bring Amberite to the foreground when Minecraft exits.',
	},
	toggleSidebar: {
		id: 'app.appearance-settings.toggle-sidebar.title',
		defaultMessage: 'Hide right sidebar',
	},
	toggleSidebarDescription: {
		id: 'app.appearance-settings.toggle-sidebar.description',
		defaultMessage: 'Hide the right sidebar by default and add a button to show or hide it.',
	},
	compactMode: { id: 'app.appearance-settings.compact-mode.title', defaultMessage: 'Compact mode' },
	compactModeDescription: {
		id: 'app.appearance-settings.compact-mode.description',
		defaultMessage: 'Display library instances in a compact row layout.',
	},
	showPlayTime: {
		id: 'app.appearance-settings.show-play-time.title',
		defaultMessage: 'Show play time',
	},
	showPlayTimeDescription: {
		id: 'app.appearance-settings.show-play-time.description',
		defaultMessage: "Show how long you've played each instance.",
	},
	hideNametag: { id: 'app.appearance-settings.hide-nametag.title', defaultMessage: 'Hide nametag' },
	hideNametagDescription: {
		id: 'app.appearance-settings.hide-nametag.description',
		defaultMessage: 'Hide your username above the player preview on the Skin selector page.',
	},
	unknownPackWarning: {
		id: 'app.appearance-settings.unknown-pack-warning.title',
		defaultMessage: 'Warn me before installing unknown modpacks',
	},
	unknownPackWarningDescription: {
		id: 'app.appearance-settings.unknown-pack-warning.description',
		defaultMessage:
			"Show a safety warning before installing a Modrinth Pack (.mrpack) that isn't hosted on Modrinth.",
	},
	skipWarnings: {
		id: 'app.appearance-settings.skip-non-essential-warnings.title',
		defaultMessage: 'Skip non-essential warnings',
	},
	skipWarningsDescription: {
		id: 'app.appearance-settings.skip-non-essential-warnings.description',
		defaultMessage:
			'Skip confirmations for low-risk actions such as duplicate installs, normal content deletion, bulk updates, unlinking, and repairs. Warnings for dangerous actions will still appear.',
	},
})

export const BehaviorTab = (h: Html.H<SettingsMessage>, context: DisplayContext) => {
	const { intl } = context
	const m = behaviorMessages
	return h.div.children(
		section(h, {
			first: true,
			children: syncRow(
				h,
				context,
				'syncBehaviorAcrossDevices',
				intl.formatMessage(m.syncTitle),
				intl.formatMessage(m.syncDescription),
				intl.formatMessage(m.syncSignedOut),
			),
		}),
		section(h, {
			title: intl.formatMessage(m.startupAndNavigation),
			children: [
				flagRow(
					h,
					context,
					'hideOnProcessStart',
					m.minimizeLauncher,
					m.minimizeLauncherDescription,
				),
				flagRow(
					h,
					context,
					'refocusOnGameClose',
					m.refocusOnGameClose,
					m.refocusOnGameCloseDescription,
				),
				flagRow(h, context, 'toggleSidebar', m.toggleSidebar, m.toggleSidebarDescription),
			],
		}),
		section(h, {
			title: intl.formatMessage(m.content),
			children: [
				flagRow(h, context, 'compactInstanceCards', m.compactMode, m.compactModeDescription),
				flagRow(h, context, 'showPlayTime', m.showPlayTime, m.showPlayTimeDescription),
				flagRow(h, context, 'hideNametagSkinsPage', m.hideNametag, m.hideNametagDescription),
			],
		}),
		section(h, {
			title: intl.formatMessage(m.confirmations),
			children: [
				flagRow(
					h,
					context,
					'warnOnUnknownModpacks',
					m.unknownPackWarning,
					m.unknownPackWarningDescription,
				),
				flagRow(h, context, 'skipNonEssentialWarnings', m.skipWarnings, m.skipWarningsDescription),
			],
		}),
		HiddenInstancesSettings(h, { onEmit: { Opened: () => SettingsMessage.Hid() } }),
	)
}

const matchesLanguage = (intl: VIntl, query: string) => {
	const needle = query.trim().toLowerCase()
	return (locale: (typeof LOCALES)[number]) =>
		needle === '' ||
		[locale.code, locale.name, intl.formatMessage(locale.translatedName)].some((text) =>
			text.toLowerCase().includes(needle),
		)
}

export const LanguageTab = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: DisplayContext,
	{ query }: { readonly query: string },
) => {
	const platform = intl.formatMessage(languageSelectorMessages.platformApp)
	const shown = LOCALES.filter(matchesLanguage(intl, query))
	return h.div.children(
		h.h2
			.class('m-0 text-xl font-semibold text-contrast')
			.children(intl.formatMessage(commonSettingsMessages.language)),
		Admonition(h, {
			type: 'warning',
			body: intl.formatMessage(languageSelectorMessages.languageWarning, { platform }),
		}).class('mt-2 mb-4'),
		h.p.class('m-0 mb-4 text-secondary').children(
			IntlFormatted(h, {
				intl,
				messageId: languageSelectorMessages.languagesDescription,
				values: { platform },
				tags: {
					'crowdin-link': (chunks) =>
						h.a
							.attrs({ href: 'https://translate.modrinth.com', target: '_blank', rel: 'noopener' })
							.class('text-link')
							.children(chunks),
				},
			}),
		),
		Input(h, {
			type: 'search',
			icon: SearchIcon,
			value: query,
			placeholder: intl.formatMessage(languageSelectorMessages.searchFieldPlaceholder),
			wrapperClass: 'mb-4 w-full',
			onInput: (value) => SettingsMessage.SearchedLanguages({ query: String(value ?? '') }),
		}),
		shown.length === 0
			? h.p
					.class('m-0 text-center text-secondary')
					.children(intl.formatMessage(languageSelectorMessages.noResults))
			: h.div
					.attr('role', 'radiogroup')
					.class('flex flex-col gap-2')
					.children(
						shown.map((locale) => {
							const selected = locale.code === client.locale
							return h.button
								.key(locale.code)
								.attrs({
									type: 'button',
									role: 'radio',
									'aria-checked': selected ? 'true' : 'false',
								})
								.class(
									'flex cursor-pointer items-center gap-3 rounded-xl border-2 border-solid bg-button-bg px-4 py-3 text-left transition-colors',
									selected ? 'border-brand' : 'border-transparent hover:border-surface-5',
								)
								.on('click', SettingsMessage.PickedLocale({ locale: locale.code }))
								.children(
									(selected ? RadioButtonCheckedIcon : RadioButtonIcon)(h).class(
										'size-5 shrink-0',
										selected && 'text-brand',
									),
									h.span.class('font-semibold text-contrast').children(locale.name),
									h.span
										.class('text-secondary')
										.children(intl.formatMessage(locale.translatedName)),
								)
						}),
					),
	)
}

/** Each feature flag and its value when the settings name none. */
const FEATURE_FLAGS: Readonly<Record<string, boolean>> = {
	project_background: false,
	page_path: false,
	server_project_qa: false,
	show_version_environment_column: false,
	server_ram_as_bytes_always_on: false,
	always_show_app_controls: false,
	pride_fundraiser: true,
	i18n_debug: false,
	localhost_sign_in: false,
	connected_submenus: false,
	sandbox_install_ctas: false,
}

export const FeatureFlagsTab = (
	h: Html.H<SettingsMessage>,
	{ client }: DisplayContext,
	{ query }: { readonly query: string },
) => {
	const needle = query.trim().toLowerCase().replaceAll(' ', '_')
	const flags = Object.entries(FEATURE_FLAGS).filter(([flag]) => flag.includes(needle))
	const setFlag = (flag: string, value: boolean) =>
		set(client, { featureFlags: { ...client.featureFlags, [flag]: value } })
	return h.div.class('flex flex-col gap-2.5').children(
		Input(h, {
			type: 'search',
			icon: SearchIcon,
			value: query,
			placeholder: 'Search flags...',
			wrapperClass: 'w-full',
			onInput: (value) => SettingsMessage.SearchedFlags({ query: String(value ?? '') }),
		}),
		flags.map(([flag, fallback]) => {
			const value = client.featureFlags[flag] ?? fallback
			return h.div
				.key(flag)
				.class('flex items-center justify-between')
				.children(
					h.h2
						.class('m-0 text-lg font-semibold capitalize text-contrast')
						.children(flag.replaceAll('_', ' ')),
					h.div.class('flex items-center gap-2').children(
						Button(h, { type: 'quiet', disabled: value === fallback })
							.on('click', setFlag(flag, fallback))
							.children('Reset to default'),
						Toggle(h, { label: flag, value, onInput: (next) => setFlag(flag, next) }),
					),
				)
		}),
		flags.length === 0 &&
			h.p.class('text-center text-secondary').children(`No flags found matching "${query}"`),
	)
}
