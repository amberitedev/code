import type { Server } from '@amberite/contracts/core'
import { Effect } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import { ensureShareable, ShareUnlinkDeclined } from './shareable.ts'

const makeServer = (uploadedModpack: boolean) =>
	({
		server_id: 'srv-1',
		uploaded_modpack: uploadedModpack ? { filename: 'pack.mrpack' } : null,
	}) as unknown as Server

describe('ensureShareable', () => {
	it('returns false without prompting when no uploaded modpack is attached', async () => {
		let prompted = false
		let unlinked = false
		const result = await Effect.runPromise(
			ensureShareable(
				makeServer(false),
				() => {
					prompted = true
					return Effect.succeed(true)
				},
				() => {
					unlinked = true
					return Effect.void
				},
			),
		)

		expect(result).toBe(false)
		expect(prompted).toBe(false)
		expect(unlinked).toBe(false)
	})

	it('unlinks and returns true when the owner confirms', async () => {
		const unlinked: string[] = []
		const result = await Effect.runPromise(
			ensureShareable(
				makeServer(true),
				() => Effect.succeed(true),
				(serverId) =>
					Effect.sync(() => {
						unlinked.push(serverId)
					}),
			),
		)

		expect(result).toBe(true)
		expect(unlinked).toEqual(['srv-1'])
	})

	it('fails with ShareUnlinkDeclined when the owner declines', async () => {
		let unlinked = false
		const exit = await Effect.runPromiseExit(
			ensureShareable(
				makeServer(true),
				() => Effect.succeed(false),
				() => {
					unlinked = true
					return Effect.void
				},
			),
		)

		expect(unlinked).toBe(false)
		expect(exit._tag).toBe('Failure')
		if (exit._tag === 'Failure') {
			const error = exit.cause.reasons[0]
			expect(error?._tag).toBe('Fail')
			if (error?._tag === 'Fail') {
				expect(error.error).toBeInstanceOf(ShareUnlinkDeclined)
			}
		}
	})
})
