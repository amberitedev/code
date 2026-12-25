import { type CoreClient, Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Command } from 'effect/ui'
import { afterEach, vi } from 'vitest'
import { expect, it } from '@effect/vitest'

import { InstallPicks, type ServerPick } from './serverPicks.ts'

const at = { coreId: 'core', serverId: 'server' }

const pick = (projectId: string, alone = false): ServerPick => ({
	projectId,
	title: projectId,
	iconUrl: null,
	projectType: 'mod',
	versionId: `${projectId}-1`,
	alone,
	needs: [],
})

afterEach(() => vi.unstubAllGlobals())

it.effect('every pick is on the server before anything a pick needs comes in', () => {
	const kept = new Map([
		['server-install-queue:core:server', JSON.stringify([pick('iris'), pick('sodium', true)])],
	])
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => kept.set(key, value),
		removeItem: (key: string) => kept.delete(key),
	})
	const got: Array<string> = []
	const call =
		(name: string) =>
		({ versionId }: { readonly versionId: string }) =>
			Effect.sync(() => got.push(`${name} ${versionId}`))
	const client = {
		AddProjectFromVersion: call('add'),
		InstallProjectWithDependencies: call('with dependencies'),
	} as unknown as CoreClient
	return Effect.gen(function* () {
		const install = yield* InstallPicks
		expect(yield* install(at)).toEqual({ _tag: 'InstalledPicks' })
		expect(got).toEqual(['add iris-1', 'add sodium-1', 'with dependencies iris-1'])
		expect(kept.size).toBe(0)
	}).pipe(
		Effect.provide(
			InstallPicks.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						Layer.mock(Cores)({ client: () => Effect.succeed(client) }),
						Layer.mock(Engine)({}),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	)
})
