import {
	type AppTheme,
	type ClientSettings,
	QUICK_INSTANCES_MAX,
} from '@amberite/contracts/settings'
import { Slider } from '@amberite/ui/components/base/Slider'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { AppearanceSettingsThemeSelector } from '@amberite/ui/layouts/shared/appearance-settings/components/AppearanceSettingsThemeSelector'
import { LanguageSettings } from '@amberite/ui/layouts/wrapped/settings/language-settings/LanguageSettings'
import { SettingsCard, SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { commonSettingsMessages } from '@amberite/ui/utils/common-messages'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import type { Html } from 'effect/ui/html'

import { SettingsMessage, type SlidingValues } from './message.ts'
import { switchRow } from './switch-row.ts'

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

type Message = { readonly id: string; readonly defaultMessage: string }

const flagRow = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: DisplayContext,
	key: ClientFlag,
	id: string,
	title: Message,
	{ description, info }: { readonly description?: Message; readonly info?: Message } = {},
) =>
	switchRow(h, {
		id,
		title: intl.formatMessage(title),
		description: description && intl.formatMessage(description),
		info: info && intl.formatMessage(info),
		value: client[key],
		onInput: (value) => set(client, { [key]: value }),
	})

/** "Sync ... across devices", which needs an Amberite account. */
const syncRow = (
	h: Html.H<SettingsMessage>,
	{ intl, client, signedIn }: DisplayContext,
	key: 'syncThemeAcrossDevices' | 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices',
	id: string,
	text: {
		readonly syncTitle: Message
		readonly syncDescription: Message
		readonly syncSignedOut: Message
	},
	covers?: ReadonlyArray<Message>,
) =>
	switchRow(h, {
		id,
		title: intl.formatMessage(text.syncTitle),
		description: intl.formatMessage(text.syncDescription),
		info:
			covers &&
			intl.formatMessage(syncMessages.covers, {
				settings: covers.map((title) => intl.formatMessage(title)).join(', '),
			}),
		value: client[key],
		unavailable: signedIn ? undefined : intl.formatMessage(text.syncSignedOut),
		onInput: (value) => set(client, { [key]: value }),
	})

const syncMessages = defineMessages({
	covers: { id: 'app.settings.sync-across-devices.covers', defaultMessage: 'Syncs: {settings}' },
})

export const appearanceMessages = defineMessages({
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

export const AppearanceTab = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	{ languageQuery }: { readonly languageQuery: string },
) => {
	const { intl, client, theme } = context
	const t = intl.formatMessage
	const m = appearanceMessages
	return h.div.class('flex flex-col gap-6').children(
		SettingsCard(h, {
			children: [
				SettingsRow(h, {
					id: 'color-theme',
					title: t(m.colorThemeTitle),
					description: t(m.colorThemeDescription),
					children: AppearanceSettingsThemeSelector(h, {
						intl,
						label: t(m.colorThemeTitle),
						value: theme,
						// Retro is a developer's theme, kept for whoever already picked it.
						options: THEMES.filter(
							(option) => option !== 'retro' || context.developerMode || theme === 'retro',
						),
						systemTheme: context.systemTheme,
						preferredDarkTheme: context.preferredDarkTheme,
						onPick: (picked) => SettingsMessage.PickedTheme({ theme: picked }),
					}),
				}),
				syncRow(h, context, 'syncThemeAcrossDevices', 'sync-theme-across-devices', m),
			],
		}),
		SettingsCard(h, {
			children: [
				flagRow(h, context, 'advancedRendering', 'advanced-rendering', m.advancedRenderingTitle, {
					description: m.advancedRenderingDescription,
				}),
				!context.macos &&
					flagRow(h, context, 'nativeDecorations', 'native-decorations', m.nativeDecorationsTitle, {
						description: m.nativeDecorationsDescription,
					}),
			],
		}),
		SettingsCard(h, {
			title: t(commonSettingsMessages.language),
			children: h.div
				.attr('data-setting', 'language')
				.class('p-4')
				.children(
					LanguageSettings(h, {
						intl,
						product: 'app',
						locale: client.locale,
						query: languageQuery,
						onQuery: (query) => SettingsMessage.SearchedLanguages({ query }),
						onPick: (locale) => SettingsMessage.PickedLocale({ locale }),
					}),
				),
		}),
	)
}

export const featuresMessages = defineMessages({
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
	worldsTabInfo: {
		id: 'app.features-settings.show-quickplay-tab.info',
		defaultMessage:
			"Quickplay lists an instance's worlds and servers, so you can start the game straight into one.",
	},
	showFilesTab: {
		id: 'app.features-settings.show-files-tab.title',
		defaultMessage: 'Show Files tab in instances',
	},
	filesTabInfo: {
		id: 'app.features-settings.show-files-tab.info',
		defaultMessage:
			"Files shows everything in an instance's folder, such as its mod configs, and lets you edit it.",
	},
	showScreenshotsTab: {
		id: 'app.features-settings.show-screenshots-tab.title',
		defaultMessage: 'Show Screenshots tab in instances',
	},
	screenshotsTabInfo: {
		id: 'app.features-settings.show-screenshots-tab.info',
		defaultMessage: 'Screenshots shows the pictures you took while playing an instance.',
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
	showJumpIn: {
		id: 'app.features-settings.show-jump-in.title',
		defaultMessage: 'Show Jump in section',
	},
	showJumpInDescription: {
		id: 'app.features-settings.show-jump-in.description',
		defaultMessage: 'Show recently played worlds and instances at the top of the Play page.',
	},
})

export const behaviorMessages = defineMessages({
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

/** What each "Sync ... across devices" on the page covers, as `preferences-sync.ts` has it. */
const SYNCED_BEHAVIOR = [
	behaviorMessages.minimizeLauncher,
	behaviorMessages.refocusOnGameClose,
	behaviorMessages.toggleSidebar,
	behaviorMessages.compactMode,
	behaviorMessages.showPlayTime,
	behaviorMessages.hideNametag,
	behaviorMessages.unknownPackWarning,
	behaviorMessages.skipWarnings,
]
const SYNCED_FEATURES = [
	featuresMessages.showSkinSelector,
	featuresMessages.quickInstances,
	featuresMessages.showJumpIn,
	featuresMessages.showWorldsTab,
	featuresMessages.showFilesTab,
	featuresMessages.showScreenshotsTab,
]

export const BehaviorTab = (
	h: Html.H<SettingsMessage>,
	context: DisplayContext,
	{
		checklistAvailable,
		checklistShown,
	}: { readonly checklistAvailable: boolean; readonly checklistShown: boolean },
) => {
	const t = context.intl.formatMessage
	const b = behaviorMessages
	const f = featuresMessages
	return h.div.class('flex flex-col gap-6').children(
		SettingsCard(h, {
			title: t(b.startupAndNavigation),
			children: [
				flagRow(h, context, 'hideOnProcessStart', 'minimize-launcher', b.minimizeLauncher, {
					description: b.minimizeLauncherDescription,
				}),
				flagRow(h, context, 'refocusOnGameClose', 'refocus-on-game-close', b.refocusOnGameClose, {
					description: b.refocusOnGameCloseDescription,
				}),
			],
		}),
		SettingsCard(h, {
			title: t(f.sidebar),
			children: [
				flagRow(h, context, 'toggleSidebar', 'toggle-sidebar', b.toggleSidebar, {
					description: b.toggleSidebarDescription,
				}),
				flagRow(
					h,
					context,
					'showSkinSelectorInSidebar',
					'show-skin-selector-in-sidebar',
					f.showSkinSelector,
					{ description: f.showSkinSelectorDescription },
				),
				checklistAvailable &&
					switchRow(h, {
						id: 'show-getting-started-checklist',
						title: t(f.showGettingStarted),
						description: t(f.showGettingStartedDescription),
						value: checklistShown,
						onInput: (shown) => SettingsMessage.ToggledChecklist({ shown }),
					}),
				SettingsRow(h, {
					id: 'quick-instances',
					title: t(f.quickInstances),
					description: t(f.quickInstancesDescription),
					control: h.div.class('w-80 max-w-full').children(
						Slider(h, {
							value: context.sliding.quickInstanceCount ?? context.client.quickInstanceCount,
							min: 0,
							max: QUICK_INSTANCES_MAX,
							label: t(f.quickInstances),
							onInput: (value) => SettingsMessage.Slid({ field: 'quickInstanceCount', value }),
							onChange: (value) => SettingsMessage.Rested({ field: 'quickInstanceCount', value }),
						}),
					),
				}),
			],
		}),
		SettingsCard(h, {
			title: t(b.content),
			children: [
				flagRow(h, context, 'showJumpIn', 'show-jump-in-section', f.showJumpIn, {
					description: f.showJumpInDescription,
				}),
				flagRow(h, context, 'compactInstanceCards', 'compact-mode', b.compactMode, {
					description: b.compactModeDescription,
				}),
				flagRow(h, context, 'showPlayTime', 'show-play-time', b.showPlayTime, {
					description: b.showPlayTimeDescription,
				}),
				flagRow(h, context, 'hideNametagSkinsPage', 'hide-nametag-skins-page', b.hideNametag, {
					description: b.hideNametagDescription,
				}),
			],
		}),
		SettingsCard(h, {
			title: t(f.instancePages),
			children: [
				flagRow(
					h,
					context,
					'showWorldsTabInInstances',
					'show-worlds-tab-in-instances',
					f.showWorldsTab,
					{ info: f.worldsTabInfo },
				),
				flagRow(
					h,
					context,
					'showFilesTabInInstances',
					'show-files-tab-in-instances',
					f.showFilesTab,
					{ info: f.filesTabInfo },
				),
				flagRow(
					h,
					context,
					'showScreenshotsTabInInstances',
					'show-screenshots-tab-in-instances',
					f.showScreenshotsTab,
					{ info: f.screenshotsTabInfo },
				),
			],
		}),
		SettingsCard(h, {
			title: t(b.confirmations),
			children: [
				flagRow(
					h,
					context,
					'warnOnUnknownModpacks',
					'warn-before-installing-unknown-modpacks',
					b.unknownPackWarning,
					{ description: b.unknownPackWarningDescription },
				),
				flagRow(
					h,
					context,
					'skipNonEssentialWarnings',
					'skip-non-essential-warnings',
					b.skipWarnings,
					{ description: b.skipWarningsDescription },
				),
			],
		}),
		SettingsCard(h, {
			children: [
				syncRow(
					h,
					context,
					'syncBehaviorAcrossDevices',
					'sync-behavior-across-devices',
					b,
					SYNCED_BEHAVIOR,
				),
				syncRow(
					h,
					context,
					'syncFeaturesAcrossDevices',
					'sync-features-across-devices',
					f,
					SYNCED_FEATURES,
				),
			],
		}),
	)
}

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
	return h.div.class('flex flex-col gap-4').children(
		Input(h, {
			type: 'search',
			icon: SearchIcon,
			value: query,
			placeholder: 'Search flags...',
			wrapperClass: 'w-full',
			onInput: (value) => SettingsMessage.SearchedFlags({ query: String(value ?? '') }),
		}),
		flags.length === 0
			? h.p.class('text-center text-secondary').children(`No flags found matching "${query}"`)
			: SettingsCard(h, {
					children: flags.map(([flag, fallback]) => {
						const value = client.featureFlags[flag] ?? fallback
						return SettingsRow(h, {
							id: flag,
							title: flag
								.replaceAll('_', ' ')
								.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
							control: h.div.class('flex items-center gap-2').children(
								Button(h, { type: 'quiet', disabled: value === fallback })
									.on('click', setFlag(flag, fallback))
									.children('Reset to default'),
								Toggle(h, { label: flag, value, onInput: (next) => setFlag(flag, next) }),
							),
						}).key(flag)
					}),
				}),
	)
}
