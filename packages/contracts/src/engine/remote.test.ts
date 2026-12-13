import * as Context from 'effect/Context'
import * as SchemaAST from 'effect/SchemaAST'
import { RpcSchema } from 'effect/rpc'
import { describe, expect, it } from 'vite-plus/test'

import { EngineRpcs, Remote } from './index'

/** Where `ast` can carry a `hostPath`, with the reach each was given. */
const hostPaths = (
	ast: SchemaAST.AST,
	at: string,
	found = new Map<string, string>(),
	seen = new Set<SchemaAST.AST>(),
): Map<string, string> => {
	if (seen.has(ast)) return found
	seen.add(ast)
	const reach = SchemaAST.resolve(ast)?.hostPath
	if (reach) found.set(at, reach)
	const walk = (inner: SchemaAST.AST, path = at) => hostPaths(inner, path, found, seen)
	switch (ast._tag) {
		case 'Objects':
			for (const property of ast.propertySignatures)
				walk(property.type, `${at}.${String(property.name)}`)
			for (const index of ast.indexSignatures) walk(index.type, `${at}[]`)
			break
		case 'Arrays':
			for (const element of [...ast.elements, ...ast.rest]) walk(element, `${at}[]`)
			break
		case 'Union':
			for (const member of ast.types) walk(member)
			break
		case 'Suspend':
			walk(ast.thunk())
			break
		case 'Declaration':
			for (const parameter of ast.typeParameters) walk(parameter)
			break
	}
	for (const link of ast.encoding ?? []) walk(link.to)
	return found
}

const rpcs = [...EngineRpcs.requests.values()].map((rpc) => {
	const found = new Map<string, string>()
	hostPaths(rpc.payloadSchema.ast, `${rpc._tag} payload`, found)
	const success = rpc.successSchema
	hostPaths(
		(RpcSchema.isStreamSchema(success) ? success.success : success).ast,
		`${rpc._tag} success`,
		found,
	)
	return { remote: Context.get(rpc.annotations, Remote), found }
})

describe('host paths', () => {
	it('reach another device only where a Core leaves them out', () => {
		const leaked = rpcs
			.filter((rpc) => rpc.remote)
			.flatMap((rpc) => [...rpc.found].filter(([, reach]) => reach !== 'omittedRemotely'))
			.map(([at]) => at)
		expect(leaked).toEqual([])
	})

	// Without these the test above passes by finding nothing.
	it('are found under nulls, arrays, optional keys and streams', () => {
		const found = new Map(rpcs.flatMap((rpc) => [...rpc.found]))
		expect(found.get('GetJavaVersions success[].path')).toBe('local')
		expect(found.get('WatchInstances success.rows[].sandbox.extraPaths[]')).toBe('local')
		expect(found.get('WatchContent success.rows[].embedded_metadata.icon_path')).toBe(
			'omittedRemotely',
		)
		expect(found.get('WatchInstallJobs success.error.context.source_path')).toBe('omittedRemotely')
	})
})
