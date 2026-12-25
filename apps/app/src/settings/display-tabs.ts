import {
	type AppTheme,
	type ClientSettings,
	QUICK_INSTANCES_MAX,
} from '@amberite/contracts/settings'
import { Slider } from '@amberite/ui/components/base/Slider'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { AppearanceSettingRow } from '@amberite/ui/layouts/shared/appearance-settings/components/AppearanceSettingRow'
import { AppearanceSettingsThemeSelector } from '@amberite/ui/layouts/shared/appearance-settings/components/AppearanceSettingsThemeSelector'
import { LanguageSettings } from '@amberite/ui/layouts/wrapped/settings/language-settings/LanguageSettings'
import {
	SettingsSection,
	SettingsSyncHeader,
	SettingsToggleRow,
} from '@amberite/ui/layouts/shared/settings/SettingsRows'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { Html } from 'effect/ui/html'

import { HiddenInstancesSettings } from '../playing/components/HiddenInstances.ts'
import { SettingsMessage, type SlidingValues } from './message.ts'

export interface DisplayContext {
	readonly intl: VIntl
	readonly client: ClientSettings
	/** What the user picked, which follows `client.theme` on this device. */
	readonly theme: AppTheme
	/** What `system` shows now. */
	readonly systemTheme: Exclude<AppTheme, 'system'>
	/** The dark theme last picked. */
	readonly preferredDarkTheme: Exclude<AppTheme, 'system'>
	readonly signedIn: boolean
	readonly developerMode: boolean
	readonly macos: boolean
	readonly sliding: SlidingValues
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
	id: string,
	title: { readonly id: string; readonly defaultMessage: string },
	description?: { readonly id: string; readonly defaultMessage: string },
) =>
	SettingsToggleRow(h, {
		id,
		title: intl.formatMessage(title),
		...(description === undefined ? {} : { description: intl.formatMessage(description) }),
		value: client[key],
		onInput: (value) => set(client, { [key]: value }),
	})

/**
 * "Sync ... across devices", which needs an Amberite account: signed out, it is off and disabled,
 * and a tooltip says why.
 */
const syncToggle = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	key: 'syncThemeAcrossDevices' | 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices',
	id: string,
	title: string,
	signedOutTooltip: string,
) => {
	const toggle = Toggle(h, {
		id,
		label: title,
		value: context.signedIn && context.client[key],
		disabled: !context.signedIn,
		onInput: (value) => set(context.client, { [key]: value }),
	})
	return context.signedIn
		? toggle
		: HoverTip(h, {
				key,
				text: signedOutTooltip,
				labelled: false,
				trigger: h.span.class('inline-flex shrink-0').children(toggle),
			})
}

const syncRow = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	key: 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices',
	id: string,
	title: string,
	description: string,
	signedOutTooltip: string,
) =>
	SettingsSyncHeader(
		h,
		h.div
			.class('flex items-center justify-between gap-4')
			.children(
				h.div.children(
					h.h2.id(`${id}-label`).class('m-0 text-lg font-semibold text-contrast').children(title),
					h.p.class('m-0 mt-1 text-secondary').children(description),
				),
				syncToggle(h, context, key, id, title, signedOutTooltip),
			),
	)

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
		id: 'settings.display.theme.sync-across-devices.amberite-sign-in-tooltip',
		defaultMessage: 'Sign into Amberite to sync theme',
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
})

const THEMES: ReadonlyArray<AppTheme> = ['dark', 'cocoa', 'light', 'oled', 'retro', 'system']

/** One of the rows under the theme, each a switch with its description greyed. */
const appearanceRow = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: DisplayContext,
	key: 'advancedRendering' | 'nativeDecorations',
	id: string,
	title: { readonly id: string; readonly defaultMessage: string },
	description: { readonly id: string; readonly defaultMessage: string },
) =>
	AppearanceSettingRow(h, {
		controlId: id,
		title: intl.formatMessage(title),
		description: intl.formatMessage(description),
		control: () =>
			Toggle(h, {
				id,
				label: intl.formatMessage(title),
				value: client[key],
				onInput: (value) => set(client, { [key]: value }),
			}),
	})

export const AppearanceTab = (h: Html.H<SettingsMessage>, context: DisplayContext) => {
	const { intl, theme } = context
	const m = appearanceMessages
	return h.div.children(
		h.section.children(
			h.div
				.class('flex flex-col gap-1')
				.children(
					h.h2
						.class('m-0 text-xl font-semibold text-contrast')
						.children(intl.formatMessage(m.colorThemeTitle)),
					h.p.class('m-0 text-secondary').children(intl.formatMessage(m.colorThemeDescription)),
				),
			AppearanceSettingsThemeSelector(h, {
				intl,
				label: intl.formatMessage(m.colorThemeTitle),
				value: theme,
				// Retro is a developer's theme, kept for whoever already picked it.
				options: THEMES.filter(
					(option) => option !== 'retro' || context.developerMode || theme === 'retro',
				),
				systemTheme: context.systemTheme,
				preferredDarkTheme: context.preferredDarkTheme,
				onPick: (picked) => SettingsMessage.PickedTheme({ theme: picked }),
			}).class('mt-4'),
			AppearanceSettingRow(h, {
				controlId: 'sync-theme-across-devices',
				headingLevel: 3,
				title: intl.formatMessage(m.syncTitle),
				description: intl.formatMessage(m.syncDescription),
				control: () =>
					syncToggle(
						h,
						context,
						'syncThemeAcrossDevices',
						'sync-theme-across-devices',
						intl.formatMessage(m.syncTitle),
						intl.formatMessage(m.syncSignedOut),
					),
			}).class('mt-6'),
		),
		h.div
			.class('mt-8 border-0 border-t border-solid border-surface-5 pt-6')
			.children(
				h.div
					.class('flex flex-col gap-6')
					.children(
						appearanceRow(
							h,
							context,
							'advancedRendering',
							'advanced-rendering',
							m.advancedRenderingTitle,
							m.advancedRenderingDescription,
						),
						!context.macos &&
							appearanceRow(
								h,
								context,
								'nativeDecorations',
								'native-decorations',
								m.nativeDecorationsTitle,
								m.nativeDecorationsDescription,
							),
					),
			),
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
		id: 'app.features-settings.sync-across-devices.amberite-signed-out-tooltip',
		defaultMessage: 'Sign into an Amberite account to sync settings.',
	},
	instancePages: { id: 'app.features-settings.instance-pages.title', defaultMessage: 'Instances' },
	showWorldsTab: {
		id: 'app.features-settings.show-quickplay-tab.title',
		defaultMessage: 'Show Quickplay tab in instances',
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
	{
		checklistAvailable,
		checklistShown,
	}: { readonly checklistAvailable: boolean; readonly checklistShown: boolean },
) => {
	const { intl } = context
	const m = featuresMessages
	return h.div.children(
		syncRow(
			h,
			context,
			'syncFeaturesAcrossDevices',
			'sync-features-across-devices',
			intl.formatMessage(m.syncTitle),
			intl.formatMessage(m.syncDescription),
			intl.formatMessage(m.syncSignedOut),
		),
		SettingsSection(h, {
			divider: false,
			title: intl.formatMessage(m.instancePages),
			children: [
				flagRow(
					h,
					context,
					'showWorldsTabInInstances',
					'show-worlds-tab-in-instances',
					m.showWorldsTab,
				),
				flagRow(
					h,
					context,
					'showFilesTabInInstances',
					'show-files-tab-in-instances',
					m.showFilesTab,
				),
				flagRow(
					h,
					context,
					'showScreenshotsTabInInstances',
					'show-screenshots-tab-in-instances',
					m.showScreenshotsTab,
				),
			],
		}).class('mt-6'),
		SettingsSection(h, {
			title: intl.formatMessage(m.sidebar),
			children: [
				flagRow(
					h,
					context,
					'showSkinSelectorInSidebar',
					'show-skin-selector-in-sidebar',
					m.showSkinSelector,
					m.showSkinSelectorDescription,
				),
				checklistAvailable &&
					SettingsToggleRow(h, {
						id: 'show-getting-started-checklist',
						title: intl.formatMessage(m.showGettingStarted),
						description: intl.formatMessage(m.showGettingStartedDescription),
						value: checklistShown,
						onInput: (shown) => SettingsMessage.ToggledChecklist({ shown }),
					}),
				h.div.class('flex flex-col gap-2.5').children(
					h.h3
						.class('m-0 text-lg font-semibold text-contrast')
						.children(intl.formatMessage(m.quickInstances)),
					Slider(h, {
						value: context.sliding.quickInstanceCount ?? context.client.quickInstanceCount,
						min: 0,
						max: QUICK_INSTANCES_MAX,
						label: intl.formatMessage(m.quickInstances),
						onInput: (value) => SettingsMessage.Slid({ field: 'quickInstanceCount', value }),
						onChange: (value) => SettingsMessage.Rested({ field: 'quickInstanceCount', value }),
					}),
					h.p.class('m-0 leading-tight').children(intl.formatMessage(m.quickInstancesDescription)),
				),
			],
		}),
		SettingsSection(h, {
			title: intl.formatMessage(m.playPage),
			children: flagRow(
				h,
				context,
				'showJumpIn',
				'show-jump-in-section',
				m.showJumpIn,
				m.showJumpInDescription,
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
		id: 'app.behavior-settings.sync-across-devices.amberite-signed-out-tooltip',
		defaultMessage: 'Sign into an Amberite account to sync settings.',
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
			'Skip confirmations for low-risk actions such as duplicate installs, normal content deletion, bulk updates, unlinking, and repairs. Warnings for dangerous actions are always shown.',
	},
})

export const BehaviorTab = (h: Html.H<SettingsMessage>, context: DisplayContext) => {
	const { intl } = context
	const m = behaviorMessages
	return h.div.children(
		syncRow(
			h,
			context,
			'syncBehaviorAcrossDevices',
			'sync-behavior-across-devices',
			intl.formatMessage(m.syncTitle),
			intl.formatMessage(m.syncDescription),
			intl.formatMessage(m.syncSignedOut),
		),
		SettingsSection(h, {
			divider: false,
			title: intl.formatMessage(m.startupAndNavigation),
			children: [
				flagRow(
					h,
					context,
					'hideOnProcessStart',
					'minimize-launcher',
					m.minimizeLauncher,
					m.minimizeLauncherDescription,
				),
				flagRow(
					h,
					context,
					'refocusOnGameClose',
					'refocus-on-game-close',
					m.refocusOnGameClose,
					m.refocusOnGameCloseDescription,
				),
				flagRow(
					h,
					context,
					'toggleSidebar',
					'toggle-sidebar',
					m.toggleSidebar,
					m.toggleSidebarDescription,
				),
			],
		}).class('mt-6'),
		SettingsSection(h, {
			title: intl.formatMessage(m.content),
			children: [
				flagRow(
					h,
					context,
					'compactInstanceCards',
					'compact-mode',
					m.compactMode,
					m.compactModeDescription,
				),
				flagRow(
					h,
					context,
					'showPlayTime',
					'show-play-time',
					m.showPlayTime,
					m.showPlayTimeDescription,
				),
				flagRow(
					h,
					context,
					'hideNametagSkinsPage',
					'hide-nametag-skins-page',
					m.hideNametag,
					m.hideNametagDescription,
				),
			],
		}),
		SettingsSection(h, {
			title: intl.formatMessage(m.confirmations),
			children: [
				flagRow(
					h,
					context,
					'warnOnUnknownModpacks',
					'warn-before-installing-unknown-modpacks',
					m.unknownPackWarning,
					m.unknownPackWarningDescription,
				),
				flagRow(
					h,
					context,
					'skipNonEssentialWarnings',
					'skip-non-essential-warnings',
					m.skipWarnings,
					m.skipWarningsDescription,
				),
			],
		}),
		context.signedIn &&
			HiddenInstancesSettings(h, { onEmit: { Opened: () => SettingsMessage.Hid() } }),
	)
}

export const LanguageTab = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: DisplayContext,
	{ query }: { readonly query: string },
) =>
	LanguageSettings(h, {
		intl,
		product: 'app',
		locale: client.locale,
		query,
		onQuery: (next) => SettingsMessage.SearchedLanguages({ query: next }),
		onPick: (locale) => SettingsMessage.PickedLocale({ locale }),
	})

/** Each feature flag the App reads and its value when the settings name none. */
const FEATURE_FLAGS: Readonly<Record<string, boolean>> = {
	project_background: false,
	page_path: false,
	show_version_environment_column: false,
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
