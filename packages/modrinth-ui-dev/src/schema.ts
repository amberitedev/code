/** The part of a TypeScript type that survives JSON. */
export type Schema =
	| { readonly kind: 'unknown' | 'null' | 'string' | 'number' | 'boolean' | 'date' }
	| { readonly kind: 'literal'; readonly value: string | number | boolean }
	| { readonly kind: 'array'; readonly item: Schema }
	| { readonly kind: 'tuple'; readonly items: ReadonlyArray<Schema> }
	| { readonly kind: 'union'; readonly options: ReadonlyArray<Schema> }
	| {
			readonly kind: 'object'
			readonly fields: Readonly<Record<string, Field>>
			readonly rest?: Schema | undefined
	  }
	| { readonly kind: 'ref'; readonly id: string }

type Field = { readonly schema: Schema; readonly optional: boolean }

/** Object types by id, so a type can contain itself. */
export type Definitions = Readonly<Record<string, Schema>>

type JsonObject = Record<string, unknown>

const EMPTY_DATE = '2026-01-01T00:00:00.000Z'
const DATE_FIELD = /(?:^|_)(?:at|created|date|modified|published|updated|until|expires|since)$/

export const isObject = (value: unknown): value is JsonObject =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

function resolve(schema: Schema, definitions: Definitions): Exclude<Schema, { kind: 'ref' }> {
	let current = schema
	while (current.kind === 'ref') current = definitions[current.id] ?? { kind: 'unknown' }
	return current
}

/** The union member `value` was meant to be, however incomplete or wrong it is. */
function pick(options: ReadonlyArray<Schema>, value: unknown, definitions: Definitions): Schema {
	const distance = (option: Schema) => {
		const type = resolve(option, definitions)
		const problems = mismatches(option, value, definitions)
		// The wrong kind of value altogether, such as an object where this option is `null`.
		if (problems.some(({ path }) => path === '')) return Infinity
		const wrong = problems.filter(({ missing }) => !missing)
		// `type: 'server'` says more about which option was meant than any number of other fields.
		const tags = wrong.filter(({ path }) => {
			const field = type.kind === 'object' ? type.fields[path] : undefined
			return field && isLiteral(resolve(field.schema, definitions), definitions)
		})
		return tags.length * 10_000 + wrong.length * 100 + problems.length
	}
	const [closest] = options
		.map((option) => ({ option, distance: distance(option) }))
		.toSorted((left, right) => (left.distance < right.distance ? -1 : 1))
	return closest?.option ?? { kind: 'unknown' }
}

function isLiteral(schema: Schema, definitions: Definitions): boolean {
	const type = resolve(schema, definitions)
	return type.kind === 'union'
		? type.options.every((option) => isLiteral(option, definitions))
		: type.kind === 'literal'
}

/** Skips the check and completion of a value whose gaps mean something. */
export class Exact {
	readonly value: unknown
	constructor(value: unknown) {
		this.value = value
	}
}

/**
 * Fills in what `value` leaves out, so a handler only names the fields it cares about and a field
 * Modrinth adds later arrives empty instead of `undefined`. With no value, answers an empty one.
 */
export function complete(
	schema: Schema,
	value: unknown,
	definitions: Definitions,
	name = '',
): unknown {
	if (value instanceof Exact) return value.value
	const type = resolve(schema, definitions)
	if (value === undefined) return empty(type, definitions, name)
	switch (type.kind) {
		case 'union':
			return complete(pick(type.options, value, definitions), value, definitions, name)
		case 'array':
			return Array.isArray(value)
				? value.map((item) => complete(type.item, item, definitions))
				: value
		case 'object': {
			if (!isObject(value)) return value
			const result: JsonObject = {}
			for (const [key, field] of Object.entries(type.fields)) {
				if (value[key] !== undefined || !field.optional) {
					result[key] = complete(field.schema, value[key], definitions, key)
				}
			}
			for (const [key, entry] of Object.entries(value)) {
				if (key in type.fields) continue
				result[key] = type.rest ? complete(type.rest, entry, definitions, key) : entry
			}
			return result
		}
		default:
			return value
	}
}

function empty(
	type: Exclude<Schema, { kind: 'ref' }>,
	definitions: Definitions,
	name: string,
): unknown {
	switch (type.kind) {
		case 'string':
			return DATE_FIELD.test(name) ? EMPTY_DATE : ''
		case 'date':
			return EMPTY_DATE
		case 'number':
			return 0
		case 'boolean':
			return false
		case 'literal':
			return type.value
		case 'array':
			return []
		case 'tuple':
			return type.items.map((item) => complete(item, undefined, definitions))
		case 'object':
			return complete(type, {}, definitions)
		case 'union': {
			if (type.options.some((option) => option.kind === 'null')) return null
			const [first] = type.options
			return first && complete(first, undefined, definitions, name)
		}
		default:
			return null
	}
}

export type Mismatch = {
	readonly path: string
	readonly problem: string
	/** Left out rather than wrong, which `complete` repairs. */
	readonly missing?: boolean
}

/** Where `value` is not what Modrinth's types say it reads. */
export function mismatches(
	schema: Schema,
	value: unknown,
	definitions: Definitions,
	path = '',
): ReadonlyArray<Mismatch> {
	if (value instanceof Exact) return []
	const type = resolve(schema, definitions)
	const wrong = (expected: string) => [
		{ path, problem: `expected ${expected}, got ${JSON.stringify(value)?.slice(0, 80)}` },
	]
	switch (type.kind) {
		case 'unknown':
			return []
		case 'null':
			return value === null || value === undefined ? [] : wrong('nothing')
		case 'string':
		case 'number':
		case 'boolean':
			return typeof value === type.kind ? [] : wrong(type.kind)
		case 'date':
			return typeof value === 'string' || typeof value === 'number' ? [] : wrong('a date')
		case 'literal':
			return value === type.value ? [] : wrong(JSON.stringify(type.value))
		case 'array':
			return Array.isArray(value)
				? value.flatMap((item, index) =>
						mismatches(type.item, item, definitions, `${path}[${index}]`),
					)
				: wrong('an array')
		case 'tuple':
			return Array.isArray(value) && value.length === type.items.length
				? type.items.flatMap((item, index) =>
						mismatches(item, value[index], definitions, `${path}[${index}]`),
					)
				: wrong(`${type.items.length} items`)
		case 'union': {
			if (type.options.some((option) => mismatches(option, value, definitions).length === 0)) {
				return []
			}
			// A wrong enum value fits no option, so naming every option says more than one of them does.
			if (type.options.every((option) => option.kind === 'literal' || option.kind === 'null')) {
				return wrong(
					type.options
						.map((option) => (option.kind === 'literal' ? JSON.stringify(option.value) : 'null'))
						.join(' | '),
				)
			}
			return mismatches(pick(type.options, value, definitions), value, definitions, path)
		}
		case 'object': {
			if (!isObject(value)) return wrong('an object')
			const known = Object.entries(type.fields).flatMap(([key, field]) => {
				const at = path ? `${path}.${key}` : key
				if (value[key] === undefined) {
					if (field.optional) return []
					const filled = JSON.stringify(complete(field.schema, undefined, definitions, key))
					return [{ path: at, problem: `left out, so the app gets ${filled}`, missing: true }]
				}
				return mismatches(field.schema, value[key], definitions, at)
			})
			const extra = Object.entries(value).flatMap(([key, entry]) => {
				const at = path ? `${path}.${key}` : key
				if (key in type.fields || entry === undefined) return []
				return type.rest
					? mismatches(type.rest, entry, definitions, at)
					: [{ path: at, problem: 'is not a field Modrinth reads' }]
			})
			return [...known, ...extra]
		}
		default:
			return []
	}
}
