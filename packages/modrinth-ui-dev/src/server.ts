import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import type * as NodeHttp from 'node:http'
import * as NodeModule from 'node:module'
import * as NodePath from 'node:path'
import * as NodeStream from 'node:stream'
import * as NodeURL from 'node:url'

import type { Plugin, ViteDevServer } from 'vite'
import { WebSocketServer } from 'ws'

import type { App } from './app.ts'
import { type Backend, createBackend } from './backend.ts'
import type { Checkout } from './checkout.ts'
import { type Api, type Contract, readContract } from './contract.ts'
import { USER } from './handlers/account.ts'
import type { HostingHandlers } from './handlers/hosting.ts'
import { createHandlers } from './handlers/index.ts'
import { createPublicApi } from './public-api.ts'

const SOURCE = import.meta.dirname
const ACCEPTED = NodePath.join(SOURCE, 'accepted-gaps.txt')
const EVENT_CODEC = '/providers/setup/app-event-codec.ts'

export type ServerOptions = {
	readonly checkout: Checkout
	readonly port: number
	/** What this run writes: instance and server files, and Vite's cache. */
	readonly dataFolder: string
	/** Answers from public APIs, shared by every run. */
	readonly cacheFolder: string
	readonly report?: (message: string) => void
}

/** Serves Modrinth App from its own source and Vite setup, with everything behind it answered here. */
export async function startServer(options: ServerOptions) {
	const { checkout, port, dataFolder, cacheFolder } = options
	const report = options.report ?? ((message: string) => console.warn(`[modrinth-ui] ${message}`))
	const origin = `http://localhost:${port}`
	const appFolder = NodePath.join(checkout.folder, 'apps/app-frontend')
	const files = NodePath.join(dataFolder, 'files')
	NodeFS.rmSync(files, { recursive: true, force: true })

	const contract = loadContract(checkout)
	let send: (event: unknown) => void = () => undefined
	const app: App = {
		publicApi: createPublicApi(cacheFolder),
		checkout: checkout.folder,
		files,
		origin,
		emit: (type, payload) => send({ type, payload }),
	}
	const { hosting, commands, routes } = await createHandlers(app)
	const backend = createBackend({
		contract,
		commands,
		routes,
		publicApi: app.publicApi,
		report,
		accepted: new Set(NodeFS.readFileSync(ACCEPTED, 'utf8').split(/\r?\n/)),
		isPrivate: (path) => path.includes(USER.id) || path.includes(USER.username),
	})

	Object.assign(process.env, apiVariables(origin))
	// Their Tailwind looks for its config in the working directory.
	process.chdir(appFolder)
	const vitePath = NodeModule.createRequire(NodePath.join(appFolder, 'package.json')).resolve(
		'vite',
	)
	const vite = (await import(NodeURL.pathToFileURL(vitePath).href)) as typeof import('vite')
	const server = await vite.createServer({
		root: appFolder,
		configFile: NodePath.join(appFolder, 'vite.config.ts'),
		cacheDir: NodePath.join(dataFolder, 'vite', checkout.commit.slice(0, 12)),
		plugins: [tauriInTheBrowser((request) => answer(request, { backend, hosting, app, contract }))],
		server: {
			port,
			strictPort: true,
			// Modrinth's policy only lets the page reach production and port 1420.
			headers: { 'content-security-policy': '' },
			fs: { allow: [checkout.folder, SOURCE, dataFolder] },
		},
	})
	send = (event) => server.ws.send('modrinth-ui:event', backend.push(contract.events, event))
	if (server.httpServer) {
		serveSockets(server.httpServer, { backend, hosting, app, contract }, report)
	}
	await server.listen()
	return { origin, contract, commands, routes, close: () => server.close() }
}

/** What Modrinth's own config reads, so its API client needs no change to talk to us. */
export const apiVariables = (origin: string) => ({
	MODRINTH_API_BASE_URL: `${origin}/__dev/labrinth`,
	MODRINTH_ARCHON_BASE_URL: `${origin}/__dev/archon`,
	SHARED_INSTANCES_API_BASE_URL: `${origin}/__dev/sharedinstances`,
})

/** The contract of a checkout, read once and kept beside its source. */
function loadContract({ folder }: Checkout): Contract {
	const reader = NodeCrypto.createHash('sha256')
	for (const name of ['contract.ts', 'schema.ts']) {
		reader.update(NodeFS.readFileSync(NodePath.join(SOURCE, name)))
	}
	const file = NodePath.join(folder, `.contract-${reader.digest('hex').slice(0, 12)}.json`)
	if (NodeFS.existsSync(file)) return JSON.parse(NodeFS.readFileSync(file, 'utf8')) as Contract
	console.log('Reading what this version asks for from its source, once per version.')
	const contract = readContract(folder)
	// Renamed into place, since another checkout may start on this version at the same time.
	const partial = `${file}.${process.pid}`
	NodeFS.writeFileSync(partial, JSON.stringify(contract))
	NodeFS.renameSync(partial, file)
	return contract
}

/** The three seams between Modrinth App and Tauri, all replaced as Vite serves the page. */
function tauriInTheBrowser(respond: (request: Request) => Promise<Response>): Plugin {
	return {
		name: 'modrinth-ui-dev',
		enforce: 'pre',
		resolveId: (id) =>
			id === '@tauri-apps/plugin-http' ? NodePath.join(SOURCE, 'plugin-http.ts') : undefined,
		// Rust sends events packed into bytes. Ours are already the objects this decodes them to.
		load: (id) =>
			id.replaceAll('\\', '/').split('?')[0]?.endsWith(EVENT_CODEC)
				? 'export const decodeAppEvent = (event) => event'
				: undefined,
		transformIndexHtml: () => [
			{
				tag: 'script',
				attrs: {
					type: 'module',
					src: `/@fs/${NodePath.join(SOURCE, 'bridge.ts').replaceAll('\\', '/')}`,
				},
				injectTo: 'head-prepend',
			},
		],
		configureServer: (server) => {
			server.middlewares.use('/__dev', (incoming, outgoing) => {
				respond(toRequest(incoming))
					.catch((error: unknown) =>
						Response.json(
							{ message: error instanceof Error ? error.message : String(error) },
							{ status: 500 },
						),
					)
					.then((response) => writeResponse(response, outgoing))
			})
		},
	}
}

type Backing = {
	readonly backend: Backend
	readonly hosting: HostingHandlers
	readonly app: App
	readonly contract: Contract
}

async function answer(request: Request, { backend, hosting, app, contract }: Backing) {
	// Any site open in the browser can reach localhost, but only our page may use this.
	const site = request.headers.get('sec-fetch-site') ?? 'none'
	if (site !== 'same-origin' && site !== 'none') return new Response(null, { status: 403 })

	const url = new URL(request.url)
	const [area = '', ...rest] = url.pathname.slice(1).split('/')
	switch (area) {
		case 'invoke': {
			const args = (await request.json()) as Record<string, unknown>
			return Response.json((await backend.invoke(decodeURIComponent(rest.join('/')), args)) ?? null)
		}
		case 'file': {
			const file = NodePath.resolve(url.searchParams.get('path') ?? '')
			if (
				!file.startsWith(NodePath.resolve(app.files) + NodePath.sep) ||
				!NodeFS.existsSync(file)
			) {
				return new Response(null, { status: 404 })
			}
			return new Response(NodeFS.readFileSync(file))
		}
		case 'other': {
			if (request.method !== 'GET') return new Response(null, { status: 502 })
			return app.publicApi.get(url.searchParams.get('url') ?? '')
		}
		case 'kyros': {
			const [node = '', ...path] = rest
			const response = await backend.request('kyros', request, `/${path.join('/')}`, node)
			return response
		}
		case 'archon':
			if (rest.join('/') === 'v1/sync') return syncStream(request, hosting, backend, contract)
	}
	const path = `/${rest.join('/')}`
	const response = await backend.request(area as Api, request, path)
	if (area === 'archon' && request.method !== 'GET') hosting.changed(path)
	return response
}

/** The stream of server changes Modrinth Hosting pages keep open. */
function syncStream(
	request: Request,
	hosting: HostingHandlers,
	backend: Backend,
	{ sync }: Contract,
) {
	const id = new URL(request.url).searchParams.get('scope')?.replace('server:', '') ?? ''
	let close: () => void = () => undefined
	const body = new ReadableStream<string>({
		start: (controller) => {
			controller.enqueue(': open\n\n')
			close = hosting.openSync(id, (event) =>
				controller.enqueue(`data: ${JSON.stringify(backend.push(sync, event))}\n\n`),
			)
		},
		cancel: () => close(),
	})
	return new Response(body.pipeThrough(new TextEncoderStream()), {
		headers: { 'content-type': 'text/event-stream' },
	})
}

function serveSockets(
	server: NonNullable<ViteDevServer['httpServer']>,
	{ backend, hosting, app, contract }: Backing,
	report: (message: string) => void,
) {
	const sockets = new WebSocketServer({ noServer: true })
	server.on(
		'upgrade',
		(request: NodeHttp.IncomingMessage, stream: NodeStream.Duplex, head: Buffer) => {
			const id = /^\/__dev\/socket\/([^/?]+)/.exec(request.url ?? '')?.[1]
			if (!id) return
			if (![undefined, app.origin].includes(request.headers.origin)) return void stream.destroy()
			sockets.handleUpgrade(request, stream, head, (socket) => {
				// Left alone, an error here would end the whole server.
				const fail = (error: unknown) => {
					report(`The socket of server ${id} failed: ${String(error)}`)
					socket.close()
				}
				const attempt = (run: () => void) => {
					try {
						run()
					} catch (error) {
						fail(error)
					}
				}
				socket.on('error', fail)
				attempt(() => {
					const { receive, close } = hosting.openSocket(id, (event) =>
						socket.send(JSON.stringify(backend.push(contract.socket, event))),
					)
					socket.on('message', (data) => attempt(() => receive(JSON.parse(String(data)))))
					socket.on('close', close)
				})
			})
		},
	)
}

function toRequest(incoming: NodeHttp.IncomingMessage): Request {
	const { method = 'GET' } = incoming
	const headers = new Headers()
	for (const [name, value] of Object.entries(incoming.headers)) {
		if (value !== undefined) headers.set(name, String(value))
	}
	const hasBody = method !== 'GET' && method !== 'HEAD'
	return new Request(new URL(incoming.url ?? '/', 'http://localhost'), {
		method,
		headers,
		body: hasBody ? NodeStream.Readable.toWeb(incoming) : null,
		duplex: 'half',
	} as RequestInit)
}

function writeResponse(response: Response, outgoing: NodeHttp.ServerResponse): void {
	// The page left before its answer was ready.
	if (outgoing.destroyed) return void response.body?.cancel()
	outgoing.writeHead(response.status, Object.fromEntries(response.headers))
	if (!response.body) {
		outgoing.end()
		return
	}
	// A page that navigates away cuts its streams off, which is no error of ours.
	NodeStream.pipeline(
		NodeStream.Readable.fromWeb(response.body as never),
		outgoing,
		() => undefined,
	)
}
