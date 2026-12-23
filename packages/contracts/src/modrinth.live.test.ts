import { describe, it } from '@effect/vitest'
import * as Arbitrary from 'effect/Arbitrary'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as JsonSchema from 'effect/JsonSchema'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as SchemaRepresentation from 'effect/SchemaRepresentation'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { HttpApi } from 'effect/http-api'
import { expect } from 'vite-plus/test'

import { ModrinthApi } from './modrinth'

// Generates answers from Modrinth's live spec and checks that our contract reads every one.
// It runs as `vp run test:live`, not with the unit tests: it needs the network, and it fails
// when Modrinth changes, not when we do.

const SPEC_URLS = [
	'https://api.modrinth.com/openapi/v2.json',
	'https://api.modrinth.com/openapi/v3.json',
]

const ref = (name: string): JsonSchema.JsonSchema => ({ $ref: `#/components/schemas/${name}` })
const arrayOf = (items: JsonSchema.JsonSchema): JsonSchema.JsonSchema => ({ type: 'array', items })

// Answers v3's spec leaves blank, with what the route sends. It has no `Collection` component,
// so that one is labrinth's `models/v3/collections.rs`.
const UNDECLARED: Record<string, JsonSchema.JsonSchema> = {
	'get /v3/organizations': arrayOf(ref('Organization')),
	'get /v3/user/{}/organizations': arrayOf(ref('Organization')),
	'get /v3/teams': arrayOf(arrayOf(ref('TeamMember'))),
	'get /v3/user/{}/collections': arrayOf({
		type: 'object',
		required: ['id', 'user', 'name', 'status', 'created', 'updated', 'projects'],
		properties: {
			id: { type: 'string' },
			user: { type: 'string' },
			name: { type: 'string' },
			description: { type: ['string', 'null'] },
			icon_url: { type: ['string', 'null'] },
			color: { type: ['integer', 'null'], minimum: 0 },
			status: { type: 'string', enum: ['listed', 'unlisted', 'private', 'rejected', 'unknown'] },
			created: { type: 'string', format: 'date-time' },
			updated: { type: 'string', format: 'date-time' },
			projects: { type: 'array', items: { type: 'string' } },
		},
	}),
}

// Answers Effect can't import: an `allOf` over a `oneOf`. This keeps the `oneOf`, the disclosure
// itself, and drops the moderation fields beside it, which we don't read.
const UNIMPORTABLE: Record<string, JsonSchema.JsonSchema> = {
	'get /v3/project/{}/disclosures': {
		type: 'object',
		required: ['disclosures'],
		properties: { disclosures: arrayOf(ref('ProjectDisclosure')) },
	},
}

interface Operation {
	readonly responses: Record<
		string,
		{ readonly content?: Record<string, { readonly schema: JsonSchema.JsonSchema }> }
	>
}

// Three edits so the generator reaches real answers: a `pattern` makes `date-time` strings RFC 3339
// (Effect's import keeps them plain), dropping `propertyNames` lets it make keys for the
// hash-keyed maps, which accept any key, and dropping v3's typed `additionalProperties` beside
// named ones (a project's loader fields, which Effect can't import) keeps the named ones.
const RFC_3339 =
	'^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|1[0-9]|2[0-8])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?(Z|[+-]0[0-9]:00)$'
const generable = (schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema => {
	const edited = { ...schema }
	delete edited.propertyNames
	if (edited.properties !== undefined && typeof edited.additionalProperties === 'object')
		delete edited.additionalProperties
	if (edited.format === 'date-time') edited.pattern = RFC_3339
	return edited
}

/** `/v2/project/:id/version` and `/v2/project/{project_id}/version` both become `/v2/project/{}/version`. */
const routeKey = (method: string, path: string) =>
	`${method.toLowerCase()} ${path.replace(/:\w+|\{\w+\}/g, '{}')}`

interface Spec {
	readonly paths: Record<string, Record<string, Operation>>
	readonly components: { readonly schemas: JsonSchema.Definitions }
}

/** Modrinth's specs, fetched once for the whole run: each route with the spec that has it. */
class LiveSpec extends Context.Service<
	LiveSpec,
	{ readonly routes: ReadonlyMap<string, { readonly spec: Spec; readonly operation: Operation }> }
>()('@amberite/contracts/modrinth.live.test/LiveSpec') {
	static readonly layer = Layer.effect(
		LiveSpec,
		Effect.gen(function* () {
			const specs = yield* Effect.forEach(SPEC_URLS, (url) =>
				Effect.gen(function* () {
					const response = yield* HttpClient.get(url)
					if (response.status !== 200)
						return yield* Effect.die(`${url} answered ${response.status}`)
					// The spec is large and Modrinth owns it; only the parts the test reads are typed.
					return (yield* response.json) as unknown as Spec
				}),
			)
			const routes = new Map(
				specs.flatMap((spec) =>
					Object.entries(spec.paths).flatMap(([path, operations]) =>
						Object.entries(operations).map(
							([method, operation]) => [routeKey(method, path), { spec, operation }] as const,
						),
					),
				),
			)
			return { routes }
		}),
	).pipe(Layer.provide(FetchHttpClient.layer))
}

/** The schema Modrinth's spec gives for an operation's 200 answer. */
const specSuccess = (spec: Spec, operation: Operation, key: string) => {
	const root =
		UNIMPORTABLE[key] ??
		operation.responses['200']?.content?.['application/json']?.schema ??
		UNDECLARED[key]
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
	it.layer(LiveSpec.layer, { excludeTestServices: true })((it) => {
		it.effect.each(endpoints)('$name reads every answer the spec allows', ({ key, ours }) =>
			Effect.gen(function* () {
				const { routes } = yield* LiveSpec
				const route = routes.get(key)
				if (route === undefined) throw new Error(`${key} is no longer in Modrinth's spec`)
				const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(ours))
				const result = yield* Arbitrary.checkEffect(
					Arbitrary.schema(specSuccess(route.spec, route.operation, key)),
					(answer) => decode(answer).pipe(Effect.as(true)),
					{ runs: 200 },
				)
				expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
			}),
		)
	})
})
