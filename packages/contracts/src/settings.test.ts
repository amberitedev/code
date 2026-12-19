import * as RpcSchema from 'effect/rpc/RpcSchema'
import * as SchemaAST from 'effect/SchemaAST'
import { describe, expect, it } from 'vite-plus/test'

import { CoreRpcs } from './core-rpcs'
import { DesktopRpcs } from './desktop'

/** The `_tag` of each error the call `tag` of `group` declares, sorted. */
const errors = (group: typeof DesktopRpcs | typeof CoreRpcs, tag: string) => {
	const rpc = group.requests.get(tag)
	if (!rpc) throw new Error(`no ${tag}`)
	// A stream's errors are on its stream schema; its own error schema is `Never`.
	const ast = RpcSchema.isStreamSchema(rpc.successSchema)
		? rpc.successSchema.error.ast
		: rpc.errorSchema.ast
	if (SchemaAST.isNever(ast)) return []
	return (SchemaAST.isUnion(ast) ? ast.types : [ast]).map(tagOf).toSorted()
}

/** The `_tag` literal of an error class, whose fields are its declaration's first parameter. */
const tagOf = (ast: SchemaAST.AST): string => {
	const fields = SchemaAST.isDeclaration(ast) ? ast.typeParameters[0] : ast
	const tag =
		fields && SchemaAST.isObjects(fields)
			? fields.propertySignatures.find((property) => property.name === '_tag')?.type
			: undefined
	return tag && SchemaAST.isLiteral(tag) ? String(tag.literal) : ast._tag
}

describe('the settings calls', () => {
	// A change here is a change to what callers handle.
	it.each([
		'GetSharedSettings',
		'SetSharedSettings',
		'WatchSharedSettings',
		'GetClientSettings',
		'SetClientSettings',
		'WatchClientSettings',
	])('%s, the App answering itself, fails only with a defect', (tag) => {
		expect(errors(DesktopRpcs, tag)).toEqual([])
	})

	it.each([
		['GetServerSettings', []],
		['SetServerSettings', ['FreshTicketNeeded']],
		['WatchServerSettings', []],
	])("%s answers only the Core's owner", (tag, own) => {
		expect(errors(CoreRpcs, tag)).toEqual(['Forbidden', 'SessionEnded', ...own].toSorted())
	})
})
