import { Arbitrary, Effect, JsonSchema, Schema, SchemaRepresentation } from 'effect'
import { HttpApi } from 'effect/http-api'
import { describe, expect, it } from 'vite-plus/test'

import { ModrinthApi } from './modrinth'

// Generates answers from Modrinth's live spec and checks that our contract reads every one.
// It runs as `vp run test:live`, not with the unit tests: it needs the network, and it fails
// when Modrinth changes, not when we do.

const SPEC_URL = 'https://api.modrinth.com/openapi/v2.json'

const spec = await fetch(SPEC_URL).then((response) => {
	if (!response.ok) throw new Error(`${SPEC_URL} answered ${response.status}`)
	return response.json() as Promise<{
		readonly paths: Record<string, Record<string, Operation>>
		readonly components: { readonly schemas: JsonSchema.Definitions }
	}>
})

interface Operation {
	readonly responses: Record<
		string,
		{ readonly content?: Record<string, { readonly schema: JsonSchema.JsonSchema }> }
	>
}

// Two edits so the generator reaches real answers:
// - The spec marks dates only with `format: date-time`, which Effect's import keeps as a plain
//   string. A pattern makes the generated strings RFC 3339 dates, as Modrinth sends.
// - The generator cannot make keys that match a `propertyNames` pattern, so every hash-keyed map
//   came out empty. Our maps accept any key, so dropping the pattern loses nothing.
const RFC_3339 =
	'^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|1[0-9]|2[0-8])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?(Z|[+-]0[0-9]:00)$'
const generable = (schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema => {
	const edited = { ...schema }
	delete edited.propertyNames
	if (edited.format === 'date-time') edited.pattern = RFC_3339
	return edited
}

/** `/v2/project/:id/version` and `/v2/project/{project_id}/version` both become `/v2/project/{}/version`. */
const routeKey = (method: string, path: string) =>
	`${method.toLowerCase()} ${path.replace(/:\w+|\{\w+\}/g, '{}')}`

const specRoutes = new Map(
	Object.entries(spec.paths).flatMap(([path, operations]) =>
		Object.entries(operations).map(
			([method, operation]) => [routeKey(method, path), operation] as const,
		),
	),
)

/** The schema Modrinth's spec gives for an operation's 200 answer. */
const specSuccess = (operation: Operation) => {
	const root = operation.responses['200']?.content?.['application/json']?.schema
	if (root === undefined) throw new Error('the spec gives no JSON body for 200')
	const document = JsonSchema.fromSchemaOpenApi3_1({ ...root, $defs: spec.components.schemas })
	return SchemaRepresentation.fromJsonSchemaDocument(document, {
		patterns: 'apply',
		onEnter: generable,
	})
}

// `reflect` hands back every schema as `Schema.Top`; ours need no services to decode.
type Ours = Schema.Codec<unknown, unknown>
const endpoints: Array<{ readonly name: string; readonly key: string; readonly ours: Ours }> = []
HttpApi.reflect(ModrinthApi, {
	onGroup: () => {},
	onEndpoint: ({ endpoint, successes }) => {
		const ours = successes.get(200)?.[0]
		if (ours === undefined) throw new Error(`${endpoint.identifier} declares no 200 answer`)
		endpoints.push({
			name: endpoint.identifier,
			key: routeKey(endpoint.method, endpoint.path),
			ours: ours as Ours,
		})
	},
})

describe("Modrinth's live spec", () => {
	it.each(endpoints)('$name reads every answer the spec allows', async ({ key, ours }) => {
		const operation = specRoutes.get(key)
		if (operation === undefined) throw new Error(`${key} is no longer in Modrinth's spec`)
		const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(ours))
		const result = await Effect.runPromise(
			Arbitrary.checkEffect(
				Arbitrary.schema(specSuccess(operation)),
				(answer) => decode(answer).pipe(Effect.as(true)),
				{ runs: 200 },
			),
		)
		expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
	})
})
