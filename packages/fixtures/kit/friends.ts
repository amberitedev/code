import { rpc } from '../src/backend.ts'
import type { Account, App } from '../src/context.ts'

/** Makes two accounts friends the way they would do it: one asks, the other accepts. */
export async function friends(first: Account | App, second: Account | App): Promise<void> {
	const [asks, accepts] = [first, second].map((who) => (who.kind === 'app' ? who.account : who))
	await rpc(asks!, 'AddFriend', { id: accepts!.id })
	await rpc(accepts!, 'AddFriend', { id: asks!.id })
}
