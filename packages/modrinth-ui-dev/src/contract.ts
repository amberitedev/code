import * as NodePath from 'node:path'

import ts from 'typescript'

import type { Definitions, Schema } from './schema.ts'

export type Api = 'labrinth' | 'archon' | 'sharedinstances' | 'kyros' | 'other'

type Command = {
	readonly at: string
	readonly result: Schema
	/** The argument names the app sends, or nothing when a call builds them elsewhere. */
	readonly args: ReadonlyArray<string> | undefined
}

export type ApiRequest = {
	readonly at: string
	readonly api: Api
	readonly method: string
	/** As sent, with `*` for each part filled in at run time: `/modrinth/v0/servers/*`. */
	readonly path: string
	readonly result: Schema
}

/** What Modrinth's UI asks its Rust side and its APIs for, and the types it reads back. */
export type Contract = {
	readonly commands: Readonly<Record<string, Command>>
	readonly requests: ReadonlyArray<ApiRequest>
	readonly events: Schema
	readonly socket: Schema
	readonly sync: Schema
	readonly definitions: Definitions
}

const APP = 'apps/app-frontend'
const API_CLIENT = 'packages/api-client/src'
const EVENT_CODEC = `${APP}/src/providers/setup/app-event-codec.ts`
const VUE_SCRIPT = '.script.ts'

/** Reads the contract out of a checkout's source, with its own types. Takes about 15 seconds. */
export function readContract(checkout: string): Contract {
	const root = checkout.replaceAll('\\', '/')
	const config = ts.getParsedCommandLineOfConfigFile(
		`${root}/${APP}/tsconfig.app.json`,
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
				throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
			},
		},
	)
	if (!config) throw new Error(`${APP}/tsconfig.app.json is gone from this version of Modrinth.`)

	const options = { ...config.options, allowJs: true, checkJs: false, noEmit: true }
	const vue = ['.vue']
	const program = ts.createProgram({
		options,
		host: vueCompilerHost(options),
		rootNames: [
			...config.fileNames.filter((file) => /\.[jt]s$/.test(file)),
			...ts.sys.readDirectory(`${root}/${API_CLIENT}`, ['.ts']),
			...[`${root}/${APP}/src`, `${root}/packages/ui/src`].flatMap((folder) =>
				ts.sys.readDirectory(folder, vue).map((file) => file + VUE_SCRIPT),
			),
		],
	})
	const checker = program.getTypeChecker()
	const { definitions, toSchema } = schemaReader(checker)

	const commands: Record<string, Command> = {}
	const requests: Array<ApiRequest> = []
	const visit = (source: ts.SourceFile, node: ts.Node) => {
		ts.forEachChild(node, (child) => visit(source, child))
		if (!ts.isCallExpression(node)) return
		const called = calledName(node)
		const [target, options] = node.arguments
		if (!target || !['invoke', 'request', 'tauriFetch'].includes(called ?? '')) return
		const path = NodePath.posix.relative(root, source.fileName).replace(VUE_SCRIPT, '')
		const at = `${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
		const type = checker.getAwaitedType(checker.getTypeAtLocation(node))
		if (!type) return
		if (called === 'invoke') {
			const command = {
				at,
				result: toSchema(type),
				args: options ? argumentNames(checker, options) : [],
			}
			for (const name of literalTexts(target)) {
				const known = commands[name]
				commands[name] = known ? mergeCommands(known, command) : command
			}
			return
		}
		// App.vue checks the session with a request of its own, outside Modrinth's API client.
		if (called === 'tauriFetch' && target.getText().includes('labrinthBaseUrl')) {
			for (const text of literalTexts(target)) {
				const result = { kind: 'unknown' } as const
				requests.push({ at, api: 'labrinth', method: 'GET', path: text.replace('*', ''), result })
			}
			return
		}
		if (!path.startsWith(`${API_CLIENT}/modules`) || !options) return
		const request = readRequest(options)
		for (const text of literalTexts(target)) {
			requests.push({
				at,
				api: request.api,
				method: request.method,
				path: `${request.version}/${text}`.replace(/\?.*$|(?<=[^/])\*$/, '').replace('//', '/'),
				result: toSchema(type),
			})
		}
	}
	for (const source of program.getSourceFiles()) {
		if (source.fileName.startsWith(root) && !source.fileName.includes('/node_modules/')) {
			visit(source, source)
		}
	}

	const exported = (file: string, name: string) => {
		const source = program.getSourceFile(`${root}/${file}`)
		const module = source && checker.getSymbolAtLocation(source)
		const symbol = module && checker.getExportsOfModule(module).find((entry) => entry.name === name)
		if (!symbol) throw new Error(`${file} no longer exports ${name}.`)
		return symbol
	}
	const [decode] = checker
		.getTypeOfSymbol(exported(EVENT_CODEC, 'decodeAppEvent'))
		.getCallSignatures()
	if (!decode) throw new Error(`decodeAppEvent in ${EVENT_CODEC} is no longer a function.`)
	const archonType = (...path: ReadonlyArray<string>) => {
		const symbol = path.reduce(
			(parent, name) => {
				const next = checker.getExportsOfModule(parent).find((entry) => entry.name === name)
				if (!next) throw new Error(`Modrinth's Archon.${path.join('.')} type lost ${name}.`)
				return next
			},
			exported(`${API_CLIENT}/modules/archon/types.ts`, 'Archon'),
		)
		return toSchema(checker.getDeclaredTypeOfSymbol(symbol))
	}

	return {
		commands,
		requests,
		events: toSchema(decode.getReturnType()),
		socket: archonType('Websocket', 'v0', 'WSEvent'),
		sync: archonType('Sync', 'v1', 'SyncEvent'),
		definitions,
	}
}

/** Lets the compiler read a `.vue` file's script as `<file>.vue.script.ts`, on the same lines. */
function vueCompilerHost(options: ts.CompilerOptions): ts.CompilerHost {
	const host = ts.createCompilerHost(options)
	const original = (file: string) => file.slice(0, -VUE_SCRIPT.length)
	return {
		...host,
		fileExists: (file) => host.fileExists(file.endsWith(VUE_SCRIPT) ? original(file) : file),
		getSourceFile: (file, target, ...rest) => {
			if (!file.endsWith(VUE_SCRIPT)) return host.getSourceFile(file, target, ...rest)
			return ts.createSourceFile(file, vueScript(host.readFile(original(file)) ?? ''), target, true)
		},
	}
}

function vueScript(text: string): string {
	let script = ''
	let end = 0
	for (const [tag, open = '', body = ''] of text.matchAll(/(<script[^>]*>)(.*?)<\/script>/gs)) {
		const start = text.indexOf(tag, end) + open.length
		script += text.slice(end, start).replace(/[^\n]/g, '') + body
		end = start + body.length
	}
	return script
}

function calledName({ expression }: ts.CallExpression): string | undefined {
	if (ts.isIdentifier(expression)) return expression.text
	return ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined
}

/** Every string an argument can be, with `*` for the parts only known at run time. */
function literalTexts(node: ts.Expression): ReadonlyArray<string> {
	if (ts.isStringLiteralLike(node)) return [node.text]
	if (ts.isConditionalExpression(node)) {
		return [...literalTexts(node.whenTrue), ...literalTexts(node.whenFalse)]
	}
	if (ts.isTemplateExpression(node)) {
		return [node.head.text + node.templateSpans.map((span) => `*${span.literal.text}`).join('')]
	}
	return []
}

/** One command from two calls: the type that says more, and every argument either call sends. */
function mergeCommands(left: Command, right: Command): Command {
	const detail = ({ result: { kind } }: Command) =>
		kind === 'unknown' ? 0 : kind === 'null' ? 1 : 2
	const best = detail(left) >= detail(right) ? left : right
	const args = left.args && right.args && [...new Set([...left.args, ...right.args])]
	return { ...best, args }
}

function argumentNames(
	checker: ts.TypeChecker,
	node: ts.Expression,
): ReadonlyArray<string> | undefined {
	const type = checker.getTypeAtLocation(node)
	if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined
	return checker.getPropertiesOfType(type).map((property) => property.name)
}

/** The base URL, version and method a `client.request(path, { … })` call resolves to. */
function readRequest(options: ts.Expression) {
	const property = (name: string) => {
		if (!ts.isObjectLiteralExpression(options)) return undefined
		const found = options.properties.find((entry) => entry.name?.getText() === name)
		return found && ts.isPropertyAssignment(found) ? found.initializer : undefined
	}
	const api = property('api')
	const method = property('method')
	const version = property('version')?.getText().replaceAll("'", '') ?? ''
	return {
		api: requestApi(api, property('useNodeAuth')),
		method: method && ts.isStringLiteralLike(method) ? method.text : 'GET',
		version: versionPath(version),
	}
}

/** The path part `client.request` makes of its `version`: `1`, `internal`, or a path of its own. */
function versionPath(version: string): string {
	if (version === '') return ''
	if (version === 'internal') return '/_internal'
	return /^\d/.test(version) ? `/v${version}` : `/${version}`
}

function requestApi(api: ts.Expression | undefined, nodeAuth: ts.Expression | undefined): Api {
	const text = api?.getText().replaceAll("'", '') ?? ''
	if (text === 'labrinth' || text === 'archon' || text === 'sharedinstances') return text
	return nodeAuth || text === '' || text.includes('getNodeBaseUrl') ? 'kyros' : 'other'
}

/** A browser or package class such as `Blob`, which no JSON answer can be. */
function isLibraryClass(symbol: ts.Symbol): boolean {
	return (
		(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) !== 0 &&
		(symbol.declarations ?? []).some((node) =>
			node.getSourceFile().fileName.includes('/node_modules/'),
		)
	)
}

function schemaReader(checker: ts.TypeChecker) {
	const definitions: Record<string, Schema> = {}
	const ids = new Map<ts.Type, string>()
	const { TypeFlags } = ts

	const define = (type: ts.Type, build: () => Schema): Schema => {
		const known = ids.get(type)
		if (known) return { kind: 'ref', id: known }
		const id = String(ids.size)
		ids.set(type, id)
		definitions[id] = build()
		return { kind: 'ref', id }
	}
	const toSchema = (type: ts.Type): Schema => {
		const { flags } = type
		if (flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) {
			return { kind: 'unknown' }
		}
		if (flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never)) {
			return { kind: 'null' }
		}
		if (type.isStringLiteral() || type.isNumberLiteral()) {
			return { kind: 'literal', value: type.value }
		}
		if (flags & TypeFlags.BooleanLiteral) {
			return { kind: 'literal', value: checker.typeToString(type) === 'true' }
		}
		if (flags & TypeFlags.StringLike) return { kind: 'string' }
		if (flags & TypeFlags.NumberLike) return { kind: 'number' }
		if (flags & TypeFlags.Boolean) return { kind: 'boolean' }
		if (type.isUnion()) {
			return define(type, () => ({ kind: 'union', options: type.types.map(toSchema) }))
		}
		if (type.isIntersection()) {
			// A branded string such as ModrinthId is still a string on the wire.
			const primitive = type.types.find(
				(part) => part.flags & (TypeFlags.StringLike | TypeFlags.NumberLike),
			)
			if (primitive) return toSchema(primitive)
		}
		if (checker.isTupleType(type)) {
			return {
				kind: 'tuple',
				items: checker.getTypeArguments(type as ts.TypeReference).map(toSchema),
			}
		}
		const item =
			checker.isArrayLikeType(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number)
		if (item) return { kind: 'array', item: toSchema(item) }
		const symbol = type.getSymbol()
		if (symbol?.name === 'Date') return { kind: 'date' }
		if (type.getCallSignatures().length > 0 || (symbol && isLibraryClass(symbol))) {
			return { kind: 'unknown' }
		}

		const rest = checker.getIndexTypeOfType(type, ts.IndexKind.String)
		return define(type, () => ({
			kind: 'object',
			fields: Object.fromEntries(
				checker.getPropertiesOfType(type).map((property) => [
					property.name,
					{
						schema: toSchema(checker.getTypeOfSymbol(property)),
						optional: (property.flags & ts.SymbolFlags.Optional) !== 0,
					},
				]),
			),
			rest: rest && toSchema(rest),
		}))
	}
	return { definitions, toSchema }
}
