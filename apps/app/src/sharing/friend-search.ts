import * as Effect from 'effect/Effect'
import { Command } from 'effect/ui'

/** The id of the friends list's search field. */
export const FRIEND_SEARCH_ID = 'friends-search'

/** Focuses the friends search, as the account menu's "Add a friend" does. */
export class FocusFriendSearch extends Command.Service<FocusFriendSearch>()(
	'friends/FocusFriendSearch',
	{},
) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sync(() => document.getElementById(FRIEND_SEARCH_ID)?.focus())),
	)
}
