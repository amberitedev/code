import { NodeServices } from '@effect/platform-node'
import { describe, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import { expect } from 'vite-plus/test'

import * as generated from '../ts/index'
import * as app from './app'
import * as core from './core'
import * as engine from './engine'
import * as protocol from './protocol'

// `check.ts` compares the types; this compares what types cannot carry, and keeps its lists whole.

const written = {
	protocol: [protocol, generated.protocol],
	core: [core, generated.core],
	engine: [engine, generated.engine],
	app: [app, generated.app],
} as const
/** The text of a file, found by a path relative to this one. */
const readText = Effect.fn('readText')(function* (relative: string) {
	const path = yield* Path.Path
	const fs = yield* FileSystem.FileSystem
	return yield* fs.readFileString(yield* path.fromFileUrl(new URL(relative, import.meta.url)))
}, Effect.provide(NodeServices.layer))

const isGroup = (value: unknown): value is Record<string, object> =>
	typeof value === 'object' &&
	value !== null &&
	!Array.isArray(value) &&
	Object.values(value).every((route) => typeof route === 'object' && route && 'path' in route)

const routeFields = ['method', 'path', 'auth', 'dangerous', 'untimed', 'body', 'response'] as const

describe.each(Object.entries(written))('%s', (name, [module, source]) => {
	it.effect('has a schema and a check for every generated type', () =>
		Effect.gen(function* () {
			const checker = yield* readText('check.ts')
			const text = yield* readText(`../ts/${name}.ts`)
			for (const [, type] of text.matchAll(/^export type (w+)/gm)) {
				expect(Schema.isSchema(module[type as keyof typeof module]), type).toBe(true)
				expect(checker, type).toContain(`		${type}: [`)
			}
		}),
	)

	it('has the generated constants and routes', () => {
		for (const [key, value] of Object.entries(source)) {
			const mine: unknown = module[key as keyof typeof module]
			if (!isGroup(value)) {
				expect(mine, key).toEqual(value)
				continue
			}
			expect(isGroup(mine), key).toBe(true)
			const routes = mine as Record<string, Record<string, unknown>>
			expect(Object.keys(routes).sort(), key).toEqual(Object.keys(value).sort())
			for (const [route, endpoint] of Object.entries(value))
				expect(pick(routes[route] ?? {}), `${key}.${route}`).toEqual(pick(endpoint))
		}
	})

	it('has no routes the generated file lacks', () => {
		const groups = Object.entries(module).filter(([, value]) => isGroup(value))
		for (const [key] of groups) expect(source, key).toHaveProperty(key)
	})
})

const pick = (from: object) =>
	Object.fromEntries(routeFields.map((field) => [field, from[field as keyof object]]))

describe('ERROR_STATUS', () => {
	it.effect('gives each code the status `ErrorCode::status()` gives it', () =>
		Effect.gen(function* () {
			const rust = yield* readText('../src/error.rs')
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
		}),
	)
})
