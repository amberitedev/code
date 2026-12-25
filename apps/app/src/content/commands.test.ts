import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { FileBusy } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Command } from 'effect/ui'
import { expect, it } from '@effect/vitest'

import { ChangeContent } from './commands.ts'

it.effect('a file that fails leaves the rest of a bulk change to go, and says why', () => {
	const removed: Array<string> = []
	return Effect.gen(function* () {
		const change = yield* ChangeContent
		const paths = ['mods/a.jar', 'mods/held.jar', 'mods/b.jar']
		expect(
			yield* change({
				where: { _tag: 'Local' },
				instanceId: 'local:survival',
				paths,
				change: 'remove',
			}),
		).toEqual({
			_tag: 'FailedChange',
			paths,
			failed: ['mods/held.jar'],
			change: 'remove',
			reason: 'mods/held.jar is open in another program. Close it and try again.',
		})
		expect(removed).toEqual(['mods/a.jar', 'mods/b.jar'])
	}).pipe(
		Effect.provide(
			ChangeContent.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						Layer.mock(Cores)({}),
						Layer.mock(Engine)({
							RemoveProject: (({ projectPath }: { readonly projectPath: string }) =>
								projectPath === 'mods/held.jar'
									? Effect.fail(new FileBusy({ path: projectPath, cause: 'held' }))
									: Effect.sync(
											() => void removed.push(projectPath),
										)) as Engine['Service']['RemoveProject'],
						}),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	)
})
