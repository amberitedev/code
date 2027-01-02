import * as NodeNet from 'node:net'
import { DevToolsServer } from '@effect/ui-devtools/node'
import { describe, expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { createBridge } from './devtools-mcp.ts'

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = NodeNet.createServer()
		server.unref()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (!address || typeof address === 'string') {
				server.close(() => reject(new Error('Could not resolve ephemeral port')))
				return
			}
			const { port } = address
			server.close((error) => (error ? reject(error) : resolve(port)))
		})
	})
}

const initMessage = {
	jsonrpc: '2.0',
	id: 1,
	method: 'initialize',
	params: {
		protocolVersion: '2025-11-25',
		capabilities: {},
		clientInfo: { name: 'test', version: '1.0.0' },
	},
}

describe('devtools-mcp bridge', () => {
	it('lists real tools before the dev stack starts and reports not running on tool call', async () => {
		const bridge = createBridge(() => undefined)
		const init = JSON.parse((await bridge.handle(initMessage)) ?? '{}') as {
			result?: { serverInfo?: { name?: string } }
		}
		expect(init.result?.serverInfo?.name).toBe('effect-ui-devtools')

		const listed = JSON.parse(
			(await bridge.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })) ?? '{}',
		) as { result?: { tools?: ReadonlyArray<{ name: string }> } }
		expect(listed.result?.tools?.some((tool) => tool.name === 'list_sessions')).toBe(true)

		const called = JSON.parse(
			(await bridge.handle({
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: { name: 'list_sessions', arguments: {} },
			})) ?? '{}',
		) as { result?: { isError?: boolean; content?: ReadonlyArray<{ text?: string }> } }
		expect(called.result?.isError).toBe(true)
		expect(called.result?.content?.[0]?.text).toContain('vp run dev')
	})

	it.live('forwards tool calls to a running DevToolsServer and recovers across restarts', () =>
		Effect.gen(function* () {
			const port = yield* Effect.promise(freePort)
			const bridge = createBridge(() => `http://127.0.0.1:${port}/mcp`)
			yield* Effect.promise(() => bridge.handle(initMessage))

			const callOnce = Effect.scoped(
				Effect.gen(function* () {
					yield* Layer.build(DevToolsServer.layer({ port }))
					return yield* Effect.promise(() =>
						bridge.handle({
							jsonrpc: '2.0',
							id: 10,
							method: 'tools/call',
							params: { name: 'list_sessions', arguments: {} },
						}),
					)
				}),
			)

			const first = JSON.parse((yield* callOnce) ?? '{}') as { result?: { isError?: boolean } }
			expect(first.result?.isError).toBe(false)

			const second = JSON.parse((yield* callOnce) ?? '{}') as { result?: { isError?: boolean } }
			expect(second.result?.isError).toBe(false)
		}),
	)
})
