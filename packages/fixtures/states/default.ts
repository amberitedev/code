// The `default` fixture as alice's App sees it: her friend bob, her Core, and Survival with
// FerriteCore, shared with bob.

import type { ClientSettings } from '@amberite/contracts/settings'
import * as DateTime from 'effect/DateTime'

import type { FixtureState } from '../src/state.ts'

/** The App's settings as a fresh install has them. */
export const freshSettings: ClientSettings = {
	maxConcurrentDownloads: 10,
	maxConcurrentWrites: 10,
	theme: 'dark',
	locale: 'en-US',
	defaultPage: 'home',
	collapsedNavigation: false,
	hideNametagSkinsPage: false,
	advancedRendering: true,
	nativeDecorations: false,
	toggleSidebar: false,
	syncThemeAcrossDevices: false,
	syncBehaviorAcrossDevices: false,
	syncFeaturesAcrossDevices: false,
	showFilesTabInInstances: true,
	showWorldsTabInInstances: true,
	showScreenshotsTabInInstances: true,
	showSkinSelectorInSidebar: true,
	showJumpIn: true,
	quickInstanceCount: 20,
	alwaysShowCopyDetails: false,
	hideInstalledModpacks: false,
	advancedFiltersCollapsed: false,
	dismissedPhotosensitivityFilterWarning: false,
	friendsActiveCollapsed: false,
	friendsOnlineCollapsed: false,
	friendsOfflineCollapsed: false,
	friendsPendingCollapsed: false,
	telemetry: true,
	discordRpc: true,
	personalizedAds: false,
	forceFullscreen: false,
	gameResolution: { width: 854, height: 480 },
	hideOnProcessStart: false,
	refocusOnGameClose: false,
	compactInstanceCards: false,
	showPlayTime: true,
	warnOnUnknownModpacks: true,
	skipNonEssentialWarnings: false,
	sandbox: {
		mode: 'never',
		allowNetwork: true,
		allowDownloads: true,
		allowDocuments: false,
		extraPaths: [],
	},
	customDir: null,
	developerMode: false,
	featureFlags: {},
	skippedUpdate: null,
	pendingUpdateToastForVersion: null,
	autoDownloadUpdates: null,
}

/**
 * The `default` fixture, applied two minutes before `now`, as the harness captures the real one.
 * `survival` is the instance's id: an instance's placeholder icon takes its color from it.
 */
export const defaultState = (now: DateTime.Utc, survival = 'survival'): FixtureState => {
	const ago = (minutes: number) => DateTime.subtract(now, { minutes })
	const iso = (minutes: number) => DateTime.formatIso(ago(minutes))
	const seconds = (minutes: number) => Math.floor(DateTime.toEpochMillis(ago(minutes)) / 1000)
	/**
	 * What the real engine puts in the instance's folder when it installs it. The options files are
	 * links into the App's synced options, which the engine lists with no size.
	 */
	const entry = (name: string, type: 'directory' | 'symlink', count: number | null) => ({
		name,
		type,
		path: name,
		modified: seconds(2),
		created: seconds(2),
		size: null,
		count,
		readOnly: false,
	})
	const account = (id: string) => ({
		id,
		username: id,
		avatarUrl: null,
		bio: null,
		created: iso(5),
		role: 'developer' as const,
		email: null,
		emailVerified: null,
		hasPassword: null,
		hasTotp: null,
		allowFriendRequests: null,
	})
	return {
		me: account('alice'),
		users: [account('bob')],
		friends: [
			{
				userId: 'bob',
				username: 'bob',
				avatarUrl: null,
				accepted: true,
				incoming: false,
				created: iso(4),
				presence: { playing: null },
			},
		],
		settings: freshSettings,
		onboarding: {
			createdInstance: true,
			signedIntoMinecraft: false,
			signedIntoAccount: true,
			showChecklist: true,
		},
		instances: [
			{
				instance: {
					id: survival,
					kind: { _tag: 'Client' },
					path: 'Survival',
					installStage: 'installed',
					name: 'Survival',
					iconPath: null,
					iconConfig: null,
					gameVersion: '1.21.1',
					protocolVersion: null,
					loader: 'fabric',
					loaderVersion: '0.20.1',
					link: null,
					sharedInstance: {
						id: 'share-survival',
						role: 'owner',
						managerId: null,
						serverManagerName: null,
						serverManagerIconUrl: null,
						linkedUserId: null,
						status: 'upToDate',
						appliedVersion: 1,
						latestVersion: 1,
						restoredFromRemote: false,
					},
					quarantined: false,
					launchBlocked: false,
					contentLocked: false,
					updateChannel: 'release',
					created: ago(3),
					modified: ago(1),
					lastPlayed: null,
					submittedTimePlayed: 0,
					recentTimePlayed: 0,
					javaPath: null,
					extraLaunchArgs: null,
					customEnvVars: null,
					memory: null,
					forceFullscreen: null,
					gameResolution: null,
					hooks: { preLaunch: null, wrapper: null, postExit: null },
					sandbox: {
						mode: null,
						allowNetwork: null,
						allowDownloads: null,
						allowDocuments: null,
						extraPaths: null,
					},
					visibleTabs: { files: true, worlds: true, screenshots: false },
				},
				content: [
					{
						path: 'mods/ferritecore-7.0.1-fabric.jar',
						file_name: 'ferritecore-7.0.1-fabric.jar',
						hash: '42dad3cb940329c809ffc65ce979c61f99265ee9',
						size: 117179,
						enabled: true,
						locked: false,
						project_type: 'mod',
						project_id: 'uXXizFIs',
						version_id: 'zQSo4nxk',
						// FerriteCore 7.0.3, which the real engine finds on Modrinth.
						update_version_id: 'sOzRw3CG',
						modified: iso(3),
						source_kind: null,
						embedded_metadata: null,
					},
				],
				worlds: [],
				files: [
					entry('mods', 'directory', 1),
					entry('command_history.txt', 'symlink', null),
					entry('hotbar.nbt', 'symlink', null),
					entry('servers.dat', 'symlink', null),
				],
				sharedWith: {
					user_ids: ['bob'],
					users: [{ id: 'bob', joinedAt: iso(1), joinType: 'invite', lastPlayed: null }],
					tokens: 0,
				},
				invites: [],
				history: [
					{
						version: 1,
						created: DateTime.toEpochMillis(ago(2)),
						gameVersion: '1.21.1',
						loader: 'fabric',
						loaderVersion: '0.16.14',
						contentCount: 1,
						diffs: [
							{
								type: 'added',
								projectId: 'uXXizFIs',
								projectName: 'FerriteCore',
								fileName: null,
								currentVersionName: null,
								newVersionName: '7.0.1-fabric',
							},
						],
						configFiles: [],
					},
				],
			},
		],
		cores: [
			{
				id: 'core-alice',
				name: "alice's Core",
				version: null,
				address: '127.0.0.1:0',
				publicAddress: null,
				certFingerprint: null,
				created: iso(5),
				lastSeen: iso(0),
			},
		],
	}
}
