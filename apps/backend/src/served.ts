import {
	BackendRpcs,
	ExternalFile,
	InstanceVersion,
	Invite,
	RemovedFile,
	StorageReport,
	VersionContent,
	VersionManifest,
} from '@amberite/contracts/backend'
import { MAX_VERSION_FILES, PUSH_BATCH_FILES } from '@amberite/contracts/limits'
import { HeldVersion } from '@amberite/contracts/store'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SchemaGetter from 'effect/SchemaGetter'
import * as SchemaIssue from 'effect/SchemaIssue'
import { RpcGroup } from 'effect/rpc'

// Decoding thousands of files as structs costs a Worker more CPU than a Free-plan request may
// spend. Calls that carry a version's files use schemas with the contract's Type and Encoded, and
// check each long list in one plain loop (`checked`), or not at all for what the backend checked
// when it was pushed (`stored`).

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown, pattern: RegExp, max = Infinity): value is string =>
	typeof value === 'string' && value.length <= max && pattern.test(value)
const isCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const SHA1 = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/

/** A list of `min` to `max` items, each read by `read`, which gives undefined for a wrong one. */
const checked = <S extends Schema.Top>(
	read: (value: unknown) => S['Type'] | undefined,
	expected: string,
	{ min = 0, max }: { min?: number; max: number },
) =>
	Schema.declareConstructor<ReadonlyArray<S['Type']>, ReadonlyArray<S['Encoded']>>()(
		[],
		() => (input, ast, options) => {
			const wrong = () => Effect.fail(new SchemaIssue.InvalidType(ast, input, options))
			if (!Array.isArray(input) || input.length < min || input.length > max) return wrong()
			const items: S['Type'][] = []
			for (const value of input) {
				const item = read(value)
				if (item === undefined) return wrong()
				items.push(item)
			}
			return Effect.succeed(items)
		},
		{ expected },
	)

/** A list the backend checked when it was pushed, answered without checking each item again. */
const stored = <S extends Schema.Top>() =>
	Schema.declareConstructor<ReadonlyArray<S['Type']>, ReadonlyArray<S['Encoded']>>()(
		[],
		() => (input, ast, options) =>
			Array.isArray(input)
				? Effect.succeed(input)
				: Effect.fail(new SchemaIssue.InvalidType(ast, input, options)),
	)

const pushedFile = (value: unknown): ExternalFile | undefined => {
	if (!isRecord(value)) return
	const { fileName, fileType, fileSize, sha1, sha256, object, objectSize, key } = value
	if (
		isText(fileName, /\S/, 1024) &&
		isText(fileType, /^[a-z0-9_-]{1,64}$/) &&
		isCount(fileSize) &&
		isText(sha1, SHA1) &&
		isText(sha256, SHA256) &&
		isText(object, SHA256) &&
		isCount(objectSize) &&
		(key === undefined || isText(key, SHA256))
	)
		return {
			fileName,
			fileType,
			fileSize,
			sha1,
			sha256,
			object,
			objectSize,
			...(key === undefined ? {} : { key }),
		}
}

const removedFile = (value: unknown): RemovedFile | undefined => {
	if (!isRecord(value)) return
	const { type, versionId, parent, filename } = value
	if (type === 'version' && isText(versionId, /\S/, 256)) return { type, versionId }
	if (type === 'path' && typeof parent === 'string' && typeof filename === 'string')
		return { type, parent, filename }
}

const heldVersion = (value: unknown): HeldVersion | undefined => {
	if (!isRecord(value)) return
	const { root, bytes } = value
	if (isText(root, SHA256) && isCount(bytes)) return { root, bytes }
}

const PushedFiles = checked<typeof ExternalFile>(
	pushedFile,
	'files with names, types, sizes and hashes',
	{ min: 1, max: PUSH_BATCH_FILES },
)

const StoredInvite = Schema.Struct({
	...Invite.fields,
	version: Schema.optionalKey(
		Schema.Struct({
			...InstanceVersion.fields,
			manifest: Schema.Struct({
				...VersionManifest.fields,
				content: Schema.Struct({
					...VersionContent.fields,
					removedFiles: stored<typeof RemovedFile>(),
				}),
				externalFiles: stored<typeof ExternalFile>(),
			}),
		}),
	),
})

/**
 * A manifest as R2 stores it, in the JSON its call answers. `rpc.ts` streams it into the answer
 * unread, where the answer's own JSON says `PLACE`.
 */
export class StoredManifest {
	static readonly PLACE = '<stored manifest>'
	constructor(readonly object: R2ObjectBody) {}
}

const StreamedVersion = Schema.Struct({
	...InstanceVersion.fields,
	manifest: Schema.instanceOf(StoredManifest, {
		toCodecJson: () =>
			Schema.link<StoredManifest>()(Schema.String, {
				encode: SchemaGetter.transform(() => StoredManifest.PLACE),
				decode: SchemaGetter.forbidden(() => 'A stored manifest is only ever sent'),
			}),
	}),
})
export type StreamedVersion = typeof StreamedVersion.Type

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>

/** The contract's call `tag`. */
const contract = <const Tag extends Rpcs['_tag']>(tag: Tag) =>
	// `requests` is keyed by tag, but its type is every call's.
	BackendRpcs.requests.get(tag) as Extract<Rpcs, { readonly _tag: Tag }>

const push = contract('CreateVersion')
const Push = Schema.Struct({
	...push.payloadSchema.fields,
	content: Schema.Struct({
		...VersionContent.fields,
		removedFiles: checked<typeof RemovedFile>(removedFile, 'removed versions and paths', {
			max: MAX_VERSION_FILES,
		}),
	}),
})
const addFiles = contract('AddVersionFiles')
const AddFiles = Schema.Struct({ ...addFiles.payloadSchema.fields, files: PushedFiles })
const Storage = Schema.Struct({
	...StorageReport.fields,
	versions: checked<typeof HeldVersion>(heldVersion, 'versions with a hash and a size', {
		max: 10_000,
	}),
})

/** Fails to compile unless `A` and `B` have the same Type and the same Encoded. */
type Same<A extends Schema.Top, B extends Schema.Top> = [
	[A['Type'], A['Encoded']],
	[B['Type'], B['Encoded']],
] extends [[B['Type'], B['Encoded']], [A['Type'], A['Encoded']]]
	? true
	: false
const sameWire: [
	Same<typeof Push, typeof push.payloadSchema>,
	Same<typeof AddFiles, typeof addFiles.payloadSchema>,
	Same<typeof Storage, typeof StorageReport>,
	Same<typeof StoredInvite, typeof Invite>,
] = [true, true, true, true]
void sameWire

/** Every call the backend answers, as the contract declares it. */
export const Served = BackendRpcs.omit(
	'AddVersionFiles',
	'CreateVersion',
	'AddServerShareVersionFiles',
	'CreateServerShareVersion',
	'ReportStorage',
	'GetLatestVersion',
	'GetVersion',
	'GetLatestShareVersion',
	'GetShareVersion',
	'GetInvite',
).add(
	addFiles.setPayload(AddFiles),
	push.setPayload(Push),
	contract('AddServerShareVersionFiles').setPayload(AddFiles),
	contract('CreateServerShareVersion').setPayload(Push),
	contract('ReportStorage').setPayload(Storage),
	contract('GetLatestVersion').setSuccess(StreamedVersion),
	contract('GetVersion').setSuccess(StreamedVersion),
	contract('GetLatestShareVersion').setSuccess(StreamedVersion),
	contract('GetShareVersion').setSuccess(StreamedVersion),
	contract('GetInvite').setSuccess(StoredInvite),
)

/** The handlers a domain answers: its share of {@link Served}, typed by each call. */
export type Handlers = Partial<RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof Served>>>
