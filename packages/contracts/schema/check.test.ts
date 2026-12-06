import * as NodeFS from 'node:fs'

import { Schema } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import * as generated from '../ts/index'
import * as app from './app'
import * as backend from './backend'
import * as core from './core'
import * as engine from './engine'
import * as protocol from './protocol'

// `check.ts` compares the types; this compares what types cannot carry, and keeps its lists whole.

const written = {
	protocol: [protocol, generated.protocol],
	backend: [backend, generated.backend],
	core: [core, generated.core],
	engine: [engine, generated.engine],
	app: [app, generated.app],
} as const
const checker = NodeFS.readFileSync(new URL('check.ts', import.meta.url), 'utf8')

const isGroup = (value: unknown): value is Record<string, object> =>
	typeof value === 'object' &&
	value !== null &&
	!Array.isArray(value) &&
	Object.values(value).every((route) => typeof route === 'object' && route && 'path' in route)

const routeFields = ['method', 'path', 'auth', 'dangerous', 'untimed', 'body', 'response'] as const

describe.each(Object.entries(written))('%s', (name, [module, source]) => {
	it('has a schema and a check for every generated type', () => {
		const text = NodeFS.readFileSync(new URL(`../ts/${name}.ts`, import.meta.url), 'utf8')
		for (const [, type] of text.matchAll(/^export type (\w+)/gm)) {
			expect(Schema.isSchema(module[type as keyof typeof module]), type).toBe(true)
			expect(checker, type).toContain(`\t\t${type}: [`)
		}
	})

	it('has the generated constants and routes', () => {
		for (const [key, value] of Object.entries(source)) {
			const mine: unknown = module[key as keyof typeof module]
			if (!isGroup(value)) {
				expect(mine, key).toEqual(value)
				continue
			}
			if (name === 'backend') continue
			expect(isGroup(mine), key).toBe(true)
			const routes = mine as Record<string, Record<string, unknown>>
			expect(Object.keys(routes).sort(), key).toEqual(Object.keys(value).sort())
			for (const [route, endpoint] of Object.entries(value))
				expect(pick(routes[route] ?? {}), `${key}.${route}`).toEqual(pick(endpoint))
		}
	})

	it('has no routes the generated file lacks', () => {
		if (name === 'backend') return
		const groups = Object.entries(module).filter(([, value]) => isGroup(value))
		for (const [key] of groups) expect(source, key).toHaveProperty(key)
	})
})

const pick = (from: object) =>
	Object.fromEntries(routeFields.map((field) => [field, from[field as keyof object]]))

describe('backend', () => {
	const generatedRoutes: Record<string, object> = Object.assign(
		{},
		...Object.values(generated.backend).filter(isGroup),
	)
	const rpcs = [backend.PublicRpcs, backend.AccountRpcs, backend.CoreRpcs, backend.DevRpcs].flatMap(
		(group) => [...group.requests.keys()],
	)
	const plain: Record<string, object> = { ...backend.http, ...backend.labrinth }

	it('has an Rpc or a plain route for each generated route, and nothing else', () => {
		expect([...rpcs, ...Object.keys(plain)].sort()).toEqual(Object.keys(generatedRoutes).sort())
	})

	it('keeps each plain route where the generated one is', () => {
		for (const [route, endpoint] of Object.entries(plain))
			expect(pick(endpoint), route).toEqual(pick(generatedRoutes[route] ?? {}))
	})

	it('checks each call by the credential its route takes', () => {
		// Public calls that check a credential themselves, as each may also go without one.
		const selfChecked = ['PollSignIn', 'RefreshSession', 'GetUsers', 'GetUser', 'ChangePassword']
		const groups = [
			[backend.AccountRpcs, 'account'],
			[backend.CoreRpcs, 'core_key'],
			[backend.DevRpcs, 'none'],
			[backend.PublicRpcs, 'none'],
		] as const
		for (const [group, auth] of groups)
			for (const tag of group.requests.keys())
				if (!selfChecked.includes(tag))
					expect(pick(generatedRoutes[tag] ?? {}).auth, tag).toBe(auth)
		for (const tag of selfChecked) expect(backend.PublicRpcs.requests.has(tag), tag).toBe(true)
	})
})

describe('ERROR_STATUS', () => {
	it('gives each code the status `ErrorCode::status()` gives it', () => {
		const rust = NodeFS.readFileSync(new URL('../src/error.rs', import.meta.url), 'utf8')
		const names = new Map(
			[...rust.matchAll(/(?:#\[serde\(rename = "(\w+)"\)\]\s*)?\n\s*(\w+),/g)].map(
				([, rename, variant = '']) => [
					variant,
					rename ?? variant.replace(/[A-Z]/g, (c, at) => (at ? '_' : '') + c.toLowerCase()),
				],
			),
		)
		const body = rust.slice(rust.indexOf('pub fn status(self)'))
		const statuses: Record<string, number> = {}
		for (const [, variants = '', status] of body
			.slice(0, body.indexOf('\n    }\n'))
			.matchAll(/((?:\|?\s*Self::\w+\s*)+)=>\s*(\d+)/g))
			for (const [, variant = ''] of variants.matchAll(/Self::(\w+)/g))
				statuses[names.get(variant) ?? variant] = Number(status)
		expect(protocol.ERROR_STATUS).toEqual(statuses)
	})
})
