import {
	ExternalFile,
	Notification,
	SharedInstance,
	UserPreferences,
	VersionContent,
} from '@amberite/contracts/backend'
import { Schema } from 'effect'

/** A JSON array of ids, the form SQL's `json_each` reads. */
export const idList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export const notificationBodyJson = Schema.encodeSync(
	Schema.fromJsonString(Notification.fields.body),
)

export const iconConfigJson = Schema.encodeSync(
	Schema.fromJsonString(SharedInstance.fields.iconConfig),
)

export const preferencesJson = Schema.encodeSync(Schema.fromJsonString(UserPreferences))

export const versionContentJson = Schema.encodeSync(Schema.fromJsonString(VersionContent))

export const externalFilesJson = Schema.encodeSync(
	Schema.fromJsonString(Schema.Array(ExternalFile)),
)
