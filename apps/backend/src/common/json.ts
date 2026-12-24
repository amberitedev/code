import { Notification, PreferencesUpdate, Share } from '@amberite/contracts/backend'
import type { HeldVersion } from '@amberite/contracts/store'
import * as Schema from 'effect/Schema'

/** A JSON array of ids, the form SQL's `json_each` reads. */
export const idList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const notificationBodyJson = Schema.encodeSync(
	Schema.fromJsonString(Notification.fields.body),
)

export const iconConfigJson = Schema.encodeSync(
	Schema.fromJsonString(Share.fields.iconConfig),
)

export const preferencesJson = Schema.encodeSync(Schema.fromJsonString(PreferencesUpdate))

/** What a Core holds, for SQL's `json_each`: each a `root` and its `bytes`. */
export const heldJson = (versions: readonly HeldVersion[]) => JSON.stringify(versions)

/** Where shares go, for SQL's `json_each`. */
export const movesJson = Schema.encodeSync(
	Schema.fromJsonString(
		Schema.Array(
			Schema.Struct({
				id: Schema.String,
				home: Schema.String,
				replica: Schema.NullOr(Schema.String),
			}),
		),
	),
)
