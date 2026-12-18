import * as RpcSchema from 'effect/rpc/RpcSchema'
import * as SchemaAST from 'effect/SchemaAST'
import { expect, it } from 'vite-plus/test'

import { DesktopRpcs } from './desktop'

const errors = (tag: string) => {
	const rpc = DesktopRpcs.requests.get(tag)
	if (!rpc) throw new Error(`no ${tag}`)
	const ast = RpcSchema.isStreamSchema(rpc.successSchema)
		? rpc.successSchema.error.ast
		: rpc.errorSchema.ast
	if (SchemaAST.isNever(ast)) return []
	return (SchemaAST.isUnion(ast) ? ast.types : [ast])
		.map((each) => {
			const fields = SchemaAST.isDeclaration(each) ? each.typeParameters[0] : each
			const tag =
				fields && SchemaAST.isObjects(fields)
					? fields.propertySignatures.find((property) => property.name === '_tag')?.type
					: undefined
			return tag && SchemaAST.isLiteral(tag) ? String(tag.literal) : each._tag
		})
		.toSorted()
}

// A change here is a change to what callers handle.
it.each([
	'AddFriend',
	'RemoveFriend',
	'BlockUser',
	'UnblockUser',
	'ReadNotification',
	'DeclineShareInvite',
])('%s fails only as the backend can', (tag) => {
	expect(errors(tag)).toEqual(['BackendRefused', 'NotSignedIn', 'SharingUnavailable'])
})

it.each(['WatchFriends', 'WatchNotifications', 'WatchShareRevisions'])(
	'%s fails only with a defect',
	(tag) => {
		expect(errors(tag)).toEqual([])
	},
)
