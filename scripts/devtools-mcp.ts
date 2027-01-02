#!/usr/bin/env node
// Stdio MCP proxy to this checkout's Effect UI DevTools HTTP MCP endpoint. Each worktree runs its
// own devtools port, so one T3 Code MCP server config can follow whichever worktree starts it.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeNet from 'node:net'
import * as NodePath from 'node:path'
import * as NodeReadline from 'node:readline'

import { DevToolsServer } from '@effect/ui-devtools/node'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

const RuntimePorts = Schema.Struct({
	ports: Schema.Struct({
		devtools: Schema.Number,
	}),
})
const decodeRuntime = Schema.decodeUnknownOption(Schema.fromJsonString(RuntimePorts))

interface JsonRpcMessage {
	readonly jsonrpc?: string
	readonly id?: string | number | null
	readonly method?: string
	readonly params?: unknown
}

const DEFAULT_INIT: JsonRpcMessage = {
	jsonrpc: '2.0',
	id: 0,
	method: 'initialize',
	params: {
		protocolVersion: '2025-11-25',
		capabilities: {},
		clientInfo: { name: 'amberite-devtools-mcp', version: '1.0.0' },
	},
}

function worktreeRoot(cwd: string): string {
	try {
		return NodeChildProcess.execFileSync('git', ['rev-parse', '--show-toplevel'], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim()
	} catch {
		return cwd
	}
}

export function resolveDevtoolsUrl(cwd: string): string | undefined {
	const file = NodePath.join(worktreeRoot(cwd), '.data', 'runtime.json')
	if (!NodeFS.existsSync(file)) return undefined
	const parsed = decodeRuntime(NodeFS.readFileSync(file, 'utf8'))
	if (parsed._tag === 'None') return undefined
	return `http://127.0.0.1:${parsed.value.ports.devtools}/mcp`
}

async function postJson(
	url: string,
	body: JsonRpcMessage,
	options?: { readonly sessionId?: string; readonly close?: boolean },
): Promise<{ readonly status: number; readonly sessionId?: string; readonly text: string }> {
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		accept: 'application/json, text/event-stream',
	}
	if (options?.sessionId) headers['mcp-session-id'] = options.sessionId
	if (options?.close) headers.connection = 'close'
	const response = await fetch(url, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
	})
	return {
		status: response.status,
		sessionId: response.headers.get('mcp-session-id') ?? undefined,
		text: await response.text(),
	}
}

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

async function queryOfflineSchema(
	initRequest: JsonRpcMessage,
	request: JsonRpcMessage,
): Promise<string> {
	const port = await freePort()
	const url = `http://127.0.0.1:${port}/mcp`
	return Effect.runPromise(
		Effect.scoped(
			Effect.gen(function* () {
				yield* Layer.build(DevToolsServer.layer({ port }))
				const init = yield* Effect.promise(() => postJson(url, initRequest, { close: true }))
				if (request.method === 'initialize') return init.text
				yield* Effect.promise(() =>
					postJson(
						url,
						{ jsonrpc: '2.0', method: 'notifications/initialized' },
						{ sessionId: init.sessionId, close: true },
					),
				)
				const answer = yield* Effect.promise(() =>
					postJson(url, request, { sessionId: init.sessionId, close: true }),
				)
				return answer.text
			}),
		),
	)
}

export function createBridge(resolveUrl: () => string | undefined) {
	let activeUrl: string | undefined
	let sessionId: string | undefined
	let lastInit: JsonRpcMessage = DEFAULT_INIT

	async function ensureSession(url: string): Promise<string | undefined> {
		if (activeUrl === url && sessionId) return sessionId
		const init = await postJson(url, { ...lastInit, id: lastInit.id ?? 0 })
		if (init.status < 200 || init.status >= 300) {
			throw new Error(`DevTools MCP initialize failed with HTTP ${init.status}`)
		}
		activeUrl = url
		sessionId = init.sessionId
		await postJson(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, { sessionId })
		return sessionId
	}

	async function forward(url: string, message: JsonRpcMessage): Promise<string | undefined> {
		if (message.method === 'initialize') {
			const init = await postJson(url, message)
			if (init.status < 200 || init.status >= 300) {
				throw new Error(`DevTools MCP initialize failed with HTTP ${init.status}`)
			}
			activeUrl = url
			sessionId = init.sessionId
			return init.text
		}
		if (message.id === undefined) {
			if (activeUrl === url && sessionId) {
				await postJson(url, message, { sessionId }).catch(() => {})
			}
			return undefined
		}
		const hadSession = activeUrl === url && sessionId !== undefined
		const send = async () => postJson(url, message, { sessionId: await ensureSession(url) })
		let answer: Awaited<ReturnType<typeof postJson>>
		try {
			answer = await send()
		} catch (error) {
			// A restarted Vite server drops pooled keep-alive sockets before replying.
			if (!hadSession) throw error
			sessionId = undefined
			answer = await send()
		}
		// The Vite server restarted under a new MCP session id; re-open once.
		if (answer.status === 400 || answer.status === 404) {
			sessionId = undefined
			answer = await send()
		}
		if (answer.status < 200 || answer.status >= 300) {
			throw new Error(`DevTools MCP returned HTTP ${answer.status}: ${answer.text}`)
		}
		return answer.text
	}

	return {
		async handle(message: JsonRpcMessage): Promise<string | undefined> {
			if (message.method === 'initialize') lastInit = message
			const url = resolveUrl()
			if (url) {
				try {
					return await forward(url, message)
				} catch {
					activeUrl = undefined
					sessionId = undefined
				}
			}
			if (message.id === undefined) return undefined
			if (message.method === 'ping') {
				return JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })
			}
			if (message.method === 'initialize' || message.method === 'tools/list') {
				return queryOfflineSchema(lastInit, message)
			}
			if (message.method === 'tools/call') {
				return JSON.stringify({
					jsonrpc: '2.0',
					id: message.id,
					result: {
						content: [
							{
								type: 'text',
								text: 'No running dev App in this checkout. Start it with `vp run dev` first.',
							},
						],
						isError: true,
					},
				})
			}
			return JSON.stringify({
				jsonrpc: '2.0',
				id: message.id,
				error: { code: -32601, message: `Method not found: ${String(message.method)}` },
			})
		},
	}
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === import.meta.filename) {
	const bridge = createBridge(() => resolveDevtoolsUrl(process.cwd()))
	const lines = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity })
	let queue = Promise.resolve()
	lines.on('line', (line) => {
		const trimmed = line.trim()
		if (!trimmed) return
		queue = queue.then(async () => {
			try {
				const message = JSON.parse(trimmed) as JsonRpcMessage
				const reply = await bridge.handle(message)
				if (reply) process.stdout.write(`${reply}\n`)
			} catch (error) {
				process.stderr.write(
					`devtools-mcp: ${error instanceof Error ? error.message : String(error)}\n`,
				)
			}
		})
	})
}
