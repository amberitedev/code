import * as RpcSchema from 'effect/rpc/RpcSchema'
import * as SchemaAST from 'effect/SchemaAST'
import { describe, expect, it } from 'vite-plus/test'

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
		['ReadInstanceFile', ['FileBusy', 'FileNotFound', 'InvalidPath']],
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
		['KillProcess', ['InvalidProcessId']],
	])('%s fails with its own errors', (tag, own) => {
		expect(errors(tag)).toEqual([...access, ...own].toSorted())
	})

	it.each([
		['GetJavaVersions', []],
		['SetJavaVersion', []],
		['FindJavaInstalls', []],
		['InstallJava', ['JavaDownloadFailed', 'JavaNotAvailable']],
		['GetSystemMemory', []],
		['ListProcesses', []],
	])('%s belongs to no instance', (tag, own) => {
		expect(errors(tag)).toEqual([...owner, ...own].toSorted())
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
		['ListInstances', caller],
		['GetInstances', caller],
		['GetInstance', access],
		['RemoveInstance', access],
		['EditInstance', [...access, 'InvalidId']],
		['KillInstance', access],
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
