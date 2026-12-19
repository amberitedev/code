import { Notification, PreferencesUpdate, SharedInstance } from '@amberite/contracts/backend'
import * as Schema from 'effect/Schema'

/** A JSON array of ids, the form SQL's `json_each` reads. */
export const idList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const notificationBodyJson = Schema.encodeSync(
	Schema.fromJsonString(Notification.fields.body),
)

export const iconConfigJson = Schema.encodeSync(
	Schema.fromJsonString(SharedInstance.fields.iconConfig),
)

export const preferencesJson = Schema.encodeSync(Schema.fromJsonString(PreferencesUpdate))

/** Stringifies a large value without walking it: the backend built it, and CPU is the budget. */
export const uncheckedJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

/** The parse that goes with `uncheckedJson`; the caller says what it holds. */
export const parseUnchecked = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
