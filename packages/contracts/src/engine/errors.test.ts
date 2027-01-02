import * as RpcSchema from 'effect/rpc/RpcSchema'
import * as SchemaAST from 'effect/SchemaAST'
import { describe, expect, it } from 'vite-plus/test'

import { HashNotFound, ProjectNotFound, VersionNotFound } from '../modrinth'
import { EngineRpcs, NotForThisKind } from './index'

/** The `_tag` of each error the call `tag` declares, sorted. */
const errors = (tag: string) => {
	const rpc = EngineRpcs.requests.get(tag)
	if (!rpc) throw new Error(`EngineRpcs has no ${tag}`)
	// A stream's errors are on its stream schema; its own error schema is `Never`.
	const ast = RpcSchema.isStreamSchema(rpc.successSchema)
		? rpc.successSchema.error.ast
		: rpc.errorSchema.ast
	const members = SchemaAST.isUnion(ast) ? ast.types : [ast]
	return members.map(tagOf).toSorted()
}

/** The `_tag` literal of an error class, whose fields are its declaration's first parameter. */
const tagOf = (ast: SchemaAST.AST): string => {
	const fields = SchemaAST.isDeclaration(ast) ? ast.typeParameters[0] : ast
	const tag =
		fields && SchemaAST.isObjects(fields)
			? fields.propertySignatures.find((property) => property.name === '_tag')?.type
			: undefined
	return tag && SchemaAST.isLiteral(tag) ? String(tag.literal) : ast._tag
}

const access = ['Forbidden', 'InstanceNotFound', 'SessionEnded']
const caller = ['Forbidden', 'SessionEnded']

describe('the Files calls', () => {
	// Each call declares only what it can fail with. A change here is a change to what callers handle.
	it.each([
		['ListInstanceFiles', ['FileNotFound', 'InvalidPath']],
		['ReadInstanceFile', ['FileBusy', 'FileNotFound', 'InvalidPath', 'LinkRefused']],
		[
			'WriteInstanceFile',
			['FileBusy', 'FileExists', 'InvalidPath', 'LinkRefused', 'ManagedByContent'],
		],
		['CreateInstanceDirectory', ['FileBusy', 'InvalidPath', 'LinkRefused', 'ManagedByContent']],
		[
			'MoveInstanceFile',
			['FileBusy', 'FileExists', 'FileNotFound', 'InvalidPath', 'LinkRefused', 'ManagedByContent'],
		],
		[
			'DeleteInstanceFile',
			[
				'FileBusy',
				'FileNotFound',
				'FolderNotEmpty',
				'InvalidPath',
				'LinkRefused',
				'ManagedByContent',
			],
		],
		[
			'ExtractInstanceZip',
			[
				'DiskFull',
				'FileBusy',
				'FileNotFound',
				'InvalidArchive',
				'InvalidPath',
				'LinkRefused',
				'ManagedByContent',
			],
		],
		['StatInstanceFile', ['FileNotFound', 'InvalidPath']],
		[
			'ZipInstanceFiles',
			[
				'FileBusy',
				'FileExists',
				'FileNotFound',
				'InvalidPath',
				'LinkRefused',
				'ManagedByContent',
				'ServerOwnedFile',
			],
		],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, ...own].toSorted())
	})
})

describe('the world and server list calls', () => {
	const worldIsKnown = ['InvalidWorldName', 'WorldNotFound']
	const serverList = ['InvalidServerList', 'ServerNotFound']
	// Every per-instance call here answers a server with NotForThisKind.
	it.each([
		['WatchInstanceWorlds', []],
		['SetWorldDisplayStatus', []],
		['GetInstanceProtocolVersion', ['VersionDataUnavailable']],
		['GetSingleplayerWorld', [...worldIsKnown, 'InvalidWorld']],
		['DeleteWorld', [...worldIsKnown, 'WorldInUse']],
		['RenameWorld', [...worldIsKnown, 'WorldInUse', 'InvalidWorld']],
		['ResetWorldIcon', worldIsKnown],
		['BackupWorld', [...worldIsKnown, 'WorldInUse']],
		['AddInstanceServer', ['InvalidServerList']],
		['EnsureManagedInstanceServer', ['InvalidServerList']],
		['DesyncInstanceServer', ['InstanceNotSyncing', 'SyncedServerNotFound']],
		['EditInstanceServer', serverList],
		['RemoveInstanceServer', serverList],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, 'NotForThisKind', ...own].toSorted())
	})

	it('GetServerStatus belongs to no instance', () => {
		expect(errors('GetServerStatus')).toEqual(
			['Forbidden', 'InvalidServerAddress', 'ServerUnreachable', 'SessionEnded'].toSorted(),
		)
	})
})

describe('the logs, Java and process calls', () => {
	const owner = ['Forbidden', 'SessionEnded']
	it.each([
		['ListInstanceLogs', []],
		['GetInstanceLogOutput', ['InvalidLogName', 'LogNotFound']],
		['DeleteInstanceLog', ['InvalidLogName', 'LogInUse', 'LogNotFound']],
		['WatchLiveLog', []],
		['ClearLiveLog', []],
		['ListInstanceProcesses', []],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, ...own].toSorted())
	})

	it.each([
		['GetJavaVersions', []],
		['SetJavaVersion', []],
		['FindJavaInstalls', []],
		['InstallJava', ['JavaDownloadFailed', 'JavaNotAvailable']],
		['GetSystemMemory', []],
		['WatchProcesses', []],
		['WatchLaunching', []],
	])('%s belongs to no instance', (tag, own) => {
		expect(errors(tag)).toEqual([...owner, ...own].toSorted())
	})
})

describe('the content calls', () => {
	const owner = ['Forbidden', 'SessionEnded']
	const change = [...access, 'ContentLocked']
	const fetching = ['ModrinthUnavailable']
	const ownPath = ['InvalidPath', 'ManagedBySharedInstance']
	it.each([
		['ListInstanceProjects', []],
		['ListInstalledProjectIds', []],
		['CheckProjectInstalled', []],
		['WatchContent', []],
		['WatchContentGroups', []],
		['CreateContentGroup', ['ContentGroupRefused']],
		['RenameContentGroup', ['ContentGroupRefused']],
		['DeleteContentGroup', ['ContentGroupRefused']],
		['OrderContentGroups', ['ContentGroupRefused']],
		['SetContentGroup', ['ContentGroupRefused']],
		['RefreshContentUpdates', ['ModrinthUnavailable']],
		['SyncContentFiles', []],
		['GetLinkedModpack', ['ModrinthUnavailable', 'ProjectNotFound']],
		['ListLinkedModpackContent', []],
		['GetContentList', []],
		['CountLinkedModpackContent', []],
		['UnlinkModpack', []],
		['ListPackExportCandidates', ['InvalidPath']],
		[
			'RepairContent',
			[
				'EarlierInstallFailed',
				'FollowsNoPack',
				'InstanceRunning',
				'ModrinthUnavailable',
				'NotForThisKind',
			],
		],
		[
			'SetSide',
			['ContentNotFound', 'FollowsSharedInstance', 'InvalidPath', 'NotAnAddon', 'NotForThisKind'],
		],
		[
			'SetSidesUnlocked',
			['ContentNotFound', 'FollowsSharedInstance', 'InvalidPath', 'NotAnAddon', 'NotForThisKind'],
		],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, ...own].toSorted())
	})

	it.each([
		['AddProjectFromVersion', [...fetching, 'VersionNotFound']],
		[
			'InstallProjectWithDependencies',
			[...fetching, 'NoCompatibleVersion', 'ProjectNotFound', 'VersionNotFound'],
		],
		[
			'UpdateProject',
			[...fetching, ...ownPath, 'FileBusy', 'NoUpdate', 'ProjectFrozen', 'VersionNotFound'],
		],
		[
			'SwitchProjectVersion',
			[...fetching, ...ownPath, 'FileBusy', 'ProjectFrozen', 'VersionNotFound'],
		],
		['ToggleProject', [...ownPath, 'ContentDamaged', 'ContentNotFound', 'FileBusy']],
		['SetProjectLocked', [...ownPath, 'ContentNotFound']],
		['RemoveProject', [...ownPath, 'ContentDamaged', 'ContentNotFound', 'FileBusy']],
	])('%s refuses locked content, and fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...change, ...own].toSorted())
	})

	it.each([['ListInstallCandidates'], ['ListDependencyContentItems']])(
		'%s belongs to no instance',
		(tag) => {
			expect(errors(tag)).toEqual(owner)
		},
	)
})

describe('the sharing calls', () => {
	// What a call that asks the backend can fail with, on top of its own errors.
	const remote = [
		'BackendRefused',
		'NotSignedIn',
		'SharedInstanceUnavailable',
		'SharingUnavailable',
	]
	const publishing = [...remote, 'PublishFailed']
	it.each([
		['WatchSharedInstanceUsers', remote],
		['GetSharedInstancePublishPreview', remote],
		['GetSharedInstancePublishSupportDetails', []],
		['DismissSharedInstanceRestoredNotice', []],
		['UnlinkSharedInstance', ['NotShareMember']],
		['RemoveSharedInstanceUsers', [...remote, 'NotShareOwner']],
		['WatchSharedInstanceInvites', [...remote, 'NotShareOwner']],
		['RevokeSharedInstanceInvite', [...remote, 'NotShareOwner']],
		['UnpublishSharedInstance', [...remote, 'NotShareOwner']],
		['InviteSharedInstanceUsers', [...publishing, 'NotShareOwner']],
		['PublishSharedInstance', [...publishing, 'NotShareOwner']],
		['CreateSharedInstanceInviteLink', [...publishing, 'InvalidInviteSettings', 'NotShareOwner']],
		['EnsureSharedInstance', [...publishing, 'NotShareable']],
		[
			'GetSharedInstanceRelinkPreview',
			[...remote, 'InvalidShareLink', 'NotShareable', 'ShareNotFound'],
		],
		['RelinkSharedInstance', [...remote, 'NotShareable']],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, ...own].toSorted())
	})

	it.each(['UnpublishRemoteSharedInstance', 'LeaveRemoteSharedInstance'])(
		'%s belongs to no instance',
		(tag) => {
			expect(errors(tag)).toEqual([...caller, ...remote].toSorted())
		},
	)
})

describe('the Modrinth not-found errors', () => {
	it.each([
		[new ProjectNotFound(), 'Modrinth has no such project.'],
		[new VersionNotFound(), 'Modrinth has no such version.'],
		[new HashNotFound(), 'Modrinth has no file with this hash.'],
	])('%s says what Modrinth lacks', (error, message) => {
		expect(error.message).toBe(message)
	})
})

describe('the workflow calls', () => {
	const owner = ['Forbidden', 'SessionEnded']
	/** The call's own errors and its middleware's, which Effect adds to every call it guards. */
	const guarded = (tag: string) => {
		const rpc = EngineRpcs.requests.get(tag)
		if (!rpc) throw new Error(`EngineRpcs has no ${tag}`)
		const middleware = [...rpc.middlewares].flatMap((service) => {
			const ast = service.error.ast
			return (SchemaAST.isUnion(ast) ? ast.types : [ast]).map(tagOf)
		})
		const own = SchemaAST.isNever(rpc.errorSchema.ast) ? [] : errors(tag)
		return [...own, ...middleware].toSorted()
	}

	it.each([
		['CreateInstance', ['InstallFailed']],
		['CreateInstanceDiscard', []],
		['CreateInstanceResume', []],
		['CreateModpackInstance', ['InstallFailed']],
		['CreateModpackInstanceDiscard', []],
		['CreateModpackInstanceResume', []],
		['CreateSharedInstance', ['InstallFailed']],
		['CreateSharedInstanceDiscard', []],
		['CreateSharedInstanceResume', []],
		['ImportInstance', ['InstallFailed']],
		['ImportInstanceDiscard', []],
		['ImportInstanceResume', []],
		['CopyInstance', ['InstallFailed']],
		['CopyInstanceDiscard', []],
		['CopyInstanceResume', []],
		['InstallExistingInstance', ['EarlierInstallFailed', 'InstallFailed', 'InstanceRunning']],
		['InstallExistingInstanceDiscard', ['EarlierInstallFailed', 'InstanceRunning']],
		['InstallExistingInstanceResume', []],
		['InstallPackToExistingInstance', ['EarlierInstallFailed', 'InstallFailed', 'InstanceRunning']],
		['InstallPackToExistingInstanceDiscard', ['EarlierInstallFailed', 'InstanceRunning']],
		['InstallPackToExistingInstanceResume', []],
		['ApplyShare', ['EarlierInstallFailed', 'InstallFailed', 'InstanceRunning']],
		['ApplyShareDiscard', ['EarlierInstallFailed', 'InstanceRunning']],
		['ApplyShareResume', []],
		['BulkUpdateContent', ['EarlierInstallFailed', 'InstallFailed', 'InstanceRunning']],
		['BulkUpdateContentDiscard', ['EarlierInstallFailed', 'InstanceRunning']],
		['BulkUpdateContentResume', []],
		['WatchWorkflows', []],
		['CancelWorkflow', ['WorkflowRunNotFound']],
	])('%s fails with its own errors and the owner check', (tag, own) => {
		expect(guarded(tag)).toEqual([...owner, ...own].toSorted())
	})
})

describe('NotForThisKind', () => {
	it('says which kind the call does not apply to', () => {
		const error = new NotForThisKind({
			instanceId: 'a',
			kind: { _tag: 'Server' },
			operation: 'Launch',
		})
		expect(error.message).toBe('Launch does not apply to a server.')
	})
})

describe('the instance calls', () => {
	it.each([
		['WatchInstances', caller],
		['GetInstances', caller],
		['GetInstance', access],
		['RemoveInstance', access],
		['EditInstance', [...access, 'InvalidId']],
		['StopInstance', access],
		['GetRecommendedJavaVersion', access],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...own].toSorted())
	})
})

describe('the store calls', () => {
	it.each(['GetStoreUsage', 'CleanStore', 'SetStoreCacheLimit'])('%s needs the host', (tag) => {
		expect(errors(tag)).toEqual(caller)
	})
})

describe('the upload and icon calls', () => {
	it.each([
		['OpenInstanceUpload', access],
		['GetInstanceUpload', access],
		[
			'AddInstanceUploadChunk',
			[...access, 'DiskFull', 'InvalidPath', 'UploadNotFound', 'UploadOver', 'WrongOffset'],
		],
		[
			'FinalizeInstanceUpload',
			[
				...access,
				'FileBusy',
				'LinkRefused',
				'ManagedByContent',
				'ServerOwnedFile',
				'UnreadableContent',
				'UploadNotFound',
				'UploadOver',
			],
		],
		['CancelInstanceUpload', [...access, 'UploadNotFound', 'UploadOver']],
		['GetInstanceIcon', [...access, 'NoIcon']],
		['SetInstanceIcon', [...access, 'InvalidIcon']],
		['SetEditedInstanceIcon', [...access, 'InvalidIcon']],
		['RemoveInstanceIcon', [...access, 'NoIcon']],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...own].toSorted())
	})
})
