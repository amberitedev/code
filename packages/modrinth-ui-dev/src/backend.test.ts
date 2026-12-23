import { describe, expect, it } from 'vite-plus/test'

import { createBackend, matchPath, mostSpecific, type Route, route } from './backend.ts'
import type { ApiRequest, Contract } from './contract.ts'

const server = {
	kind: 'object',
	fields: { id: { schema: { kind: 'string' }, optional: false } },
} as const
const request = (method: string, path: string): ApiRequest => ({
	at: 'client.ts:1',
	api: 'labrinth',
	method,
	path,
	result: server,
})
const contract: Contract = {
	commands: {
		rename: { at: 'app.ts:1', result: { kind: 'null' }, args: ['newName'] },
	},
	requests: [request('GET', '/v2/project/*'), request('PATCH', '/v2/project/*')],
	events: { kind: 'unknown' },
	socket: { kind: 'unknown' },
	sync: { kind: 'unknown' },
	definitions: {},
}

/** A backend that records what it would have asked the real API, which answers `status`. */
function setup(status = 200, routes: ReadonlyArray<Route> = []) {
	const asked: Array<string> = []
	const reports: Array<string> = []
	const backend = createBackend({
		contract,
		routes,
		commands: { rename: ({ name }: { name: string }) => void name },
		publicApi: {
			get: (url) => {
				asked.push(url)
				return Promise.resolve(Response.json({ id: 'real' }, { status }))
			},
			modrinth: () => Promise.reject(new Error('unused')),
		},
		report: (message) => reports.push(message),
		accepted: new Set(['GET labrinth /v2/project/* answers id: left out, so the app gets ""']),
		isPrivate: (path) => path.includes('made-up'),
	})
	const send = (method: string, path: string) =>
		backend.request(
			'labrinth',
			new Request(`http://localhost${path}`, { method }),
			path.split('?')[0] ?? '',
		)
	return { asked, reports, backend, send }
}

describe('requests without a handler', () => {
	it('reads real data', async () => {
		const { asked, send } = setup()
		expect(await (await send('GET', '/v2/project/sodium')).json()).toEqual({ id: 'real' })
		expect(asked).toEqual(['https://api.modrinth.com/v2/project/sodium'])
	})

	it('never sends the real API a write or our made-up account', async () => {
		const { asked, send } = setup()
		await send('PATCH', '/v2/project/sodium')
		await send('GET', '/v2/project/made-up')
		await send('GET', '/v2/project/sodium?ids=made-up')
		expect(asked).toEqual([])
	})

	it('gets an empty answer of the right type where the real API wants an account', async () => {
		const { reports, send } = setup(401)
		expect(await (await send('GET', '/v2/project/sodium')).json()).toEqual({ id: '' })
		expect(reports).toEqual([
			'No handler for GET labrinth /v2/project/* (client.ts:1), so the app gets {"id":""}',
		])
	})
})

it('reports a handler that reads an argument the app does not send', async () => {
	const { backend, reports } = setup()
	await backend.invoke('rename', { newName: 'A' })
	expect(reports).toEqual(['rename reads name, but the app sends newName'])
})

it('reports a required field a handler leaves out, unless that is accepted', async () => {
	const { reports, backend, send } = setup(200, [route('GET labrinth /v2/project/:id', () => ({}))])
	expect(await (await send('GET', '/v2/project/a')).json()).toEqual({ id: '' })
	expect(reports).toEqual([])

	backend.push(server, {})
	expect(reports).toEqual(['Event undefined answers id: left out, so the app gets ""'])
})

it('hands a route its path parts, decoded', async () => {
	const { send } = setup(200, [route('GET labrinth /v2/project/:id', ({ id }) => ({ id }))])
	expect(await (await send('GET', '/v2/project/a%20b')).json()).toEqual({ id: 'a b' })
})

it('prefers a fixed path over a pattern that also matches', () => {
	const entries = [{ path: '/servers/:id' }, { path: '/servers/limits' }]
	expect(matchPath('/servers/:id', '/servers/limits')).toEqual({ id: 'limits' })
	expect(mostSpecific(entries)).toEqual({ path: '/servers/limits' })
})
