import type { TabbedModalSearchEntry } from '@amberite/ui/components/modal/TabbedModal'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonSettingsMessages } from '@amberite/ui/utils/common-messages'

import { JAVA_MAJOR_VERSIONS } from '../java/java.ts'
import { javaInstallationMessages as java } from '../java/JavaInstallations.ts'
import { sandboxMessages as sandbox } from '../playing/components/SandboxSettingsForm.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'
import { accountMessages as account } from './AccountTab.ts'
import { appCacheMessages as cache } from './AppCache.ts'
import { appDirectoryMessages as directory } from './AppDirectory.ts'
import { contentStorageMessages as storage } from './ContentStorage.ts'
import {
	appearanceMessages as appearance,
	behaviorMessages as behavior,
	featuresMessages as features,
} from './display-tabs.ts'
import type { SettingsTab } from './message.ts'
import { profileMessages as profile } from './ProfileTab.ts'
import { socialMessages as social } from './SocialTab.ts'
import {
	hookMessages as hooks,
	javaMessages as launch,
	privacyMessages as privacy,
	resourceMessages as resources,
	troubleshootingTabMessages as troubleshooting,
	windowMessages as window,
} from './system-tabs.ts'

type Text = Parameters<VIntl['formatMessage']>[0]
/** A row's `SettingsRow` id, its title and description, and other names people look for it by. */
type Row = readonly [
	id: string,
	title: Text,
	description?: Text | undefined,
	keywords?: ReadonlyArray<string>,
]

const ROWS: Partial<Record<SettingsTab, ReadonlyArray<Row>>> = {
	appearance: [
		[
			'color-theme',
			appearance.colorThemeTitle,
			appearance.colorThemeDescription,
			['dark mode', 'light mode', 'oled'],
		],
		['sync-theme-across-devices', appearance.syncTitle, appearance.syncDescription],
		[
			'advanced-rendering',
			appearance.advancedRenderingTitle,
			appearance.advancedRenderingDescription,
			['performance', 'animations'],
		],
		[
			'native-decorations',
			appearance.nativeDecorationsTitle,
			appearance.nativeDecorationsDescription,
			['title bar', 'decorations'],
		],
		['language', commonSettingsMessages.language, undefined, ['translation', 'locale']],
	],
	behavior: [
		['minimize-launcher', behavior.minimizeLauncher, behavior.minimizeLauncherDescription],
		['refocus-on-game-close', behavior.refocusOnGameClose, behavior.refocusOnGameCloseDescription],
		['toggle-sidebar', behavior.toggleSidebar, behavior.toggleSidebarDescription],
		[
			'show-skin-selector-in-sidebar',
			features.showSkinSelector,
			features.showSkinSelectorDescription,
		],
		[
			'show-getting-started-checklist',
			features.showGettingStarted,
			features.showGettingStartedDescription,
		],
		['quick-instances', features.quickInstances, features.quickInstancesDescription],
		['show-jump-in-section', features.showJumpIn, features.showJumpInDescription, ['home']],
		['compact-mode', behavior.compactMode, behavior.compactModeDescription, ['list', 'cards']],
		['show-play-time', behavior.showPlayTime, behavior.showPlayTimeDescription, ['hours']],
		['hide-nametag-skins-page', behavior.hideNametag, behavior.hideNametagDescription],
		['show-worlds-tab-in-instances', features.showWorldsTab, features.worldsTabInfo],
		['show-files-tab-in-instances', features.showFilesTab, features.filesTabInfo],
		['show-screenshots-tab-in-instances', features.showScreenshotsTab, features.screenshotsTabInfo],
		[
			'warn-before-installing-unknown-modpacks',
			behavior.unknownPackWarning,
			behavior.unknownPackWarningDescription,
		],
		[
			'skip-non-essential-warnings',
			behavior.skipWarnings,
			behavior.skipWarningsDescription,
			['confirmations'],
		],
		['sync-behavior-across-devices', behavior.syncTitle, behavior.syncDescription],
		['sync-features-across-devices', features.syncTitle, features.syncDescription],
	],
	account: [
		['profile-picture', profile.profilePicture, profile.description, ['avatar']],
		['display-name', profile.displayName, undefined, ['nickname', 'username']],
		['bio', profile.bioTitle, profile.bioDescription],
		['minecraft-accounts', account.linked, account.linkedDescription, ['link', 'microsoft']],
		['delete-account', account.deleteTitle, account.deleteDescription],
	],
	privacy: [
		['discord-rpc', privacy.discord, privacy.discordDescription, ['rpc']],
		['telemetry', privacy.enableTelemetry, privacy.telemetryDescription, ['analytics', 'tracking']],
		['friend-requests', social.friendRequestsTitle, social.friendRequestsDescription],
		['activity-status', social.activityTitle, social.activityDescription, ['online']],
		['shared-instance-invites', social.invitesTitle, social.invitesDescription],
		['blocked-users', social.blockedTitle, social.blockedDescription, ['unblock']],
	],
	sandbox: [
		['sandbox-mode', sandbox.title, sandbox.description, ['security']],
		['sandbox-allowNetwork', sandbox.network, sandbox.networkDescription, ['internet']],
		['sandbox-allowDownloads', sandbox.downloads, sandbox.downloadsDescription],
		['sandbox-allowDocuments', sandbox.documents, sandbox.documentsDescription],
		['sandbox-folders', sandbox.folders, sandbox.foldersDescription],
	],
	launch: [
		['memory', launch.memory, launch.memoryDescription, ['ram']],
		['fullscreen', window.fullscreen, window.fullscreenDescription],
		['width', window.width, window.widthDescription, ['resolution', 'size']],
		['height', window.height, window.heightDescription, ['resolution', 'size']],
		['java-args', launch.javaArguments, launch.javaArgumentsDescription, ['jvm', 'flags']],
		['env-vars', launch.environmentVariables, launch.environmentVariablesDescription],
		['preLaunch', hooks.preLaunch, hooks.preLaunchDescription, ['command']],
		['wrapper', hooks.wrapper, hooks.wrapperDescription, ['command']],
		['postExit', hooks.postExit, hooks.postExitDescription, ['command']],
	],
	storage: [
		['content-storage', storage.title, storage.description, ['disk space']],
		['store-cache-limit', storage.limit, storage.limitDescription, ['cache']],
		['app-directory', directory.title, directory.description, ['folder', 'move']],
		['database-backups', troubleshooting.backups, troubleshooting.backupsDescription],
	],
	troubleshooting: [
		[
			'debug-info',
			troubleshootingMessages.debugInfoTitle,
			troubleshooting.debugInfoDescription,
			['logs', 'support'],
		],
		['app-cache', cache.title, cache.description],
		[
			'maxConcurrentDownloads',
			resources.downloads,
			resources.downloadsDescription,
			['speed', 'network'],
		],
		['maxConcurrentWrites', resources.writes, resources.writesDescription, ['disk']],
		[
			'always-show-copy-details',
			troubleshooting.copyDetails,
			troubleshooting.copyDetailsDescription,
		],
	],
}

/** The rows in the Launch page's Advanced fold, which opens for the one the search picked. */
export const ADVANCED_ROWS: ReadonlyArray<string> = [
	'java-args',
	'env-vars',
	'preLaunch',
	'wrapper',
	'postExit',
]

/** Every setting the search finds, without the rows named in `absent`. Cores and Sharing are found as pages. */
export const searchEntries = (
	intl: VIntl,
	absent: ReadonlyArray<string>,
): ReadonlyArray<TabbedModalSearchEntry> => [
	...(Object.entries(ROWS) as ReadonlyArray<[SettingsTab, ReadonlyArray<Row>]>).flatMap(
		([tab, rows]) =>
			rows
				.filter(([id]) => !absent.includes(id))
				.map(([id, title, description, keywords]) => ({
					id,
					tab,
					title: intl.formatMessage(title),
					...(description === undefined ? {} : { description: intl.formatMessage(description) }),
					...(keywords === undefined ? {} : { keywords }),
				})),
	),
	...JAVA_MAJOR_VERSIONS.map((version) => ({
		id: `java-${version}`,
		tab: 'launch',
		title: intl.formatMessage(java.location, { version }),
		keywords: ['path', 'installation'],
	})),
]
