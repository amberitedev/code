import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { AccessibleShare } from '@amberite/client-runtime/queries/sharing'
import type { Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'

/** An installed Fabric 1.21.1 instance named and keyed `name`, with `fields` over it. */
export const instance = (name: string, fields: Partial<Instance> = {}): Instance => ({
	id: name,
	kind: { _tag: 'Client' },
	path: name,
	installStage: 'installed',
	name,
	iconPath: null,
	iconConfig: null,
	gameVersion: '1.21.1',
	protocolVersion: null,
	loader: 'fabric',
	loaderVersion: null,
	link: null,
	sharedInstance: null,
	quarantined: false,
	launchBlocked: false,
	contentLocked: false,
	updateChannel: 'release',
	created: DateTime.makeUnsafe(0),
	modified: DateTime.makeUnsafe(0),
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
	visibleTabs: { files: true, worlds: true, screenshots: true },
	...fields,
})

/** A stopped Fabric 1.21.1 server named and keyed `name` on the Core "Home", with `fields` over it. */
export const onCore = (name: string, fields: Partial<Server> = {}): ServerOnCore => ({
	coreId: 'home',
	coreName: 'Home',
	online: true,
	server: {
		serverId: name,
		name,
		ownerId: 'me',
		net: { ip: null, port: 25565, outside: null, gamePort: 25565, onThisComputer: false },
		installing: false,
		needsSetup: false,
		loader: 'fabric',
		loaderVersion: null,
		gameVersion: '1.21.1',
		upstream: null,
		icon: null,
		power: 'stopped',
		runningSince: null,
		linkedInstance: null,
		uploadedModpack: null,
		sharedInstanceId: null,
		reachability: null,
		players: null,
		memoryMb: 2048,
		memoryUsedMb: null,
		cpuPercent: null,
		createdAt: DateTime.makeUnsafe(0),
		updateChannel: 'release',
		eulaAccepted: true,
		...fields,
	},
})

/** A Fabric 1.21.1 share of a friend named and keyed `name`, with `fields` over it. */
export const share = (name: string, fields: Partial<AccessibleShare> = {}): AccessibleShare => ({
	id: name,
	name,
	icon: null,
	iconConfig: null,
	ownerId: 'friend',
	version: 1,
	gameVersion: '1.21.1',
	loader: 'fabric',
	owned: false,
	...fields,
})
