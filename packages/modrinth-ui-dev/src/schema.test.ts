import { describe, expect, it } from 'vite-plus/test'

import { complete, mismatches, type Schema } from './schema.ts'

const string = { kind: 'string' } as const
const nothing = { kind: 'null' } as const
const field = (schema: Schema, optional = false) => ({ schema, optional })
const literal = (value: string) => ({ kind: 'literal', value }) as const

const world = (type: string, fields: Record<string, ReturnType<typeof field>>): Schema => ({
	kind: 'object',
	fields: { type: field(literal(type)), name: field(string), ...fields },
})
const definitions = {
	world: {
		kind: 'union',
		options: [
			world('singleplayer', { path: field(string) }),
			world('server', { address: field(string), icon: field(string, true) }),
		],
	},
	tree: {
		kind: 'object',
		fields: { children: field({ kind: 'array', item: { kind: 'ref', id: 'tree' } }) },
	},
} satisfies Record<string, Schema>
const worldOrNothing: Schema = { kind: 'union', options: [nothing, { kind: 'ref', id: 'world' }] }

describe('complete', () => {
	it('fills in required fields and leaves optional ones out', () => {
		expect(complete(worldOrNothing, { type: 'server', name: 'A' }, definitions)).toEqual({
			type: 'server',
			name: 'A',
			address: '',
		})
	})

	it('answers nothing where the type allows it, and an empty value where it does not', () => {
		expect(complete(worldOrNothing, undefined, definitions)).toBeNull()
		expect(complete({ kind: 'ref', id: 'tree' }, undefined, definitions)).toEqual({ children: [] })
	})

	it('gives empty dates that a page can format', () => {
		const schema: Schema = { kind: 'object', fields: { created_at: field(string) } }
		expect(complete(schema, {}, {})).toEqual({ created_at: '2026-01-01T00:00:00.000Z' })
	})
})

describe('mismatches', () => {
	it('names an unknown field by the option its type names, not as a value that should be null', () => {
		const value = { type: 'server', name: 'A', address: 'a', port: 1, path: 'b' }
		expect(mismatches(worldOrNothing, value, definitions)).toEqual([
			{ path: 'port', problem: 'is not a field Modrinth reads' },
			{ path: 'path', problem: 'is not a field Modrinth reads' },
		])
	})

	it('finds a wrong value inside a type that contains itself', () => {
		const value = { children: [{ children: [{ children: 'none' }] }] }
		expect(mismatches({ kind: 'ref', id: 'tree' }, value, definitions)).toEqual([
			{ path: 'children[0].children[0].children', problem: 'expected an array, got "none"' },
		])
	})

	it('lists what an enum allows', () => {
		const schema: Schema = { kind: 'union', options: [literal('running'), literal('idle')] }
		expect(mismatches(schema, 'stopped', {})).toEqual([
			{ path: '', problem: 'expected "running" | "idle", got "stopped"' },
		])
	})
})
