import { Notification, SearchUser } from '@amberite/contracts/backend'
import { Friends } from '@amberite/contracts/desktop'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Desktop } from '../desktop.ts'

// The desktop host's watches fail only on a bug or a closed window, so a failure is a defect.

/** The signed-in account's friends, requests and blocked accounts, live. */
export class WatchFriends extends Query.StreamService<WatchFriends>()('friends/WatchFriends', {
	success: Friends,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => Stream.orDie(desktop.WatchFriends())),
	)
}

/** The signed-in account's unread notifications, live. */
export class WatchNotifications extends Query.StreamService<WatchNotifications>()(
	'friends/WatchNotifications',
	{ success: Schema.Array(Notification) },
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => Stream.orDie(desktop.WatchNotifications())),
	)
}

/** Accounts whose username starts with `query`, from the backend's public search. */
export class SearchUsers extends Query.Service<SearchUsers>()('friends/SearchUsers', {
	args: { query: Schema.String },
	success: Schema.Array(SearchUser),
	error: Schema.String,
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ query }) =>
					backend.SearchUsers({ query }).pipe(Effect.mapError((error) => error.message)),
		),
	)
}
