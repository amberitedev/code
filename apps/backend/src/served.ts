import { BackendRpcs, StorageReport } from '@amberite/contracts/backend'
import { HeldVersion } from '@amberite/contracts/store'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SchemaIssue from 'effect/SchemaIssue'
import type { RpcGroup } from 'effect/rpc'

const SHA256 = /^[0-9a-f]{64}$/

const isHeld = (value: unknown): value is HeldVersion =>
	typeof value === 'object' &&
	value !== null &&
	'root' in value &&
	typeof value.root === 'string' &&
	SHA256.test(value.root) &&
	'bytes' in value &&
	Number.isSafeInteger(value.bytes) &&
	Number(value.bytes) >= 0

/**
 * A Core's versions, thousands of them, checked in one plain loop: decoding each as a struct costs
 * a Worker more CPU than a Free-plan request may spend. It has the contract's Type and Encoded.
 */
const HeldVersions = Schema.declareConstructor<
	readonly HeldVersion[],
	ReadonlyArray<(typeof HeldVersion)['Encoded']>
>()(
	[],
	() => (input, ast, options) =>
		Array.isArray(input) && input.length <= 10_000 && input.every(isHeld)
			? Effect.succeed(input)
			: Effect.fail(new SchemaIssue.InvalidType(ast, input, options)),
	{ expected: 'versions with a hash and a size' },
)

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>
type ReportStorage = Extract<Rpcs, { readonly _tag: 'ReportStorage' }>

// `requests` is keyed by tag, but its type is every call's.
const reportStorage = BackendRpcs.requests.get('ReportStorage') as ReportStorage

/** Every call the backend answers, as the contract declares it. */
export const Served = BackendRpcs.omit('ReportStorage').add(
	reportStorage.setPayload(Schema.Struct({ ...StorageReport.fields, versions: HeldVersions })),
)

/** The handlers a domain answers: its share of {@link Served}, typed by each call. */
export type Handlers = Partial<RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof Served>>>
