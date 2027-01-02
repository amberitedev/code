import { explaining } from '@amberite/client-runtime/calls'
import { Engine } from '@amberite/client-runtime/engine'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Query } from 'effect/ui'
import { expect, test } from 'vite-plus/test'

import { javaStatus, JavaVersions, windowless } from './java.ts'

const java17 = {
	parsedVersion: 17,
	version: '17.0.9',
	architecture: 'x86_64',
	path: '/jdk/bin/java',
}

test('a path is valid only when a Java of the asked version runs there', () => {
	expect(javaStatus('', null, 17)).toBe('empty')
	expect(javaStatus('/jdk/bin/java', undefined, 17)).toBe('checking')
	expect(javaStatus('/jdk/bin/java', null, 17)).toBe('invalid')
	expect(javaStatus('/jdk/bin/java', java17, 21)).toBe('invalid')
	expect(javaStatus('/jdk/bin/java', java17, 17)).toBe('valid')
	expect(javaStatus('/jdk/bin/java', java17, null)).toBe('valid')
})

test('a console Java on Windows becomes its windowless one', () => {
	expect(windowless('C:/jdk/bin/java.exe')).toBe('C:/jdk/bin/javaw.exe')
	expect(windowless('/jdk/bin/java')).toBe('/jdk/bin/java')
})

it.effect('the Javas the engine refuses to list fail with its reason, not as a crash', () =>
	Effect.gen(function* () {
		expect(yield* Effect.flip(JavaVersions.get({}))).toMatchObject({
			message: 'The database is locked.',
		})
	}).pipe(
		Effect.provide(
			Layer.merge(JavaVersions.layer, Query.layer()).pipe(
				Layer.provideMerge(
					Layer.succeed(
						Engine,
						explaining('app', {
							GetJavaVersions: () => Effect.die('The database is locked.'),
						} as Partial<Engine['Service']> as Engine['Service']),
					),
				),
			),
		),
	),
)
