import { PreferencesUpdate, Share } from '@amberite/contracts/backend'
import * as Schema from 'effect/Schema'

/** A JSON array of ids, the form SQL's `json_each` reads. */
export const idList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const iconConfigJson = Schema.encodeSync(Schema.fromJsonString(Share.fields.iconConfig))

export const preferencesJson = Schema.encodeSync(Schema.fromJsonString(PreferencesUpdate))

/** Flat rows, for SQL's `json_each`. */
export const rowsJson = (rows: readonly object[]) => JSON.stringify(rows)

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
