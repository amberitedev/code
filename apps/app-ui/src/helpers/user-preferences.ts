import { type PreferencesUpdate, social } from '@amberite/contracts/backend'
import { Backend } from '@amberite/client-runtime/backend'

export const get_user_preferences = (userId: string) =>
	Backend.use((backend) => backend.call(social.GetPreferences, { params: { id: userId } }))

export const patch_user_preferences = (userId: string, preferences: PreferencesUpdate) =>
	Backend.use((backend) =>
		backend.call(social.EditPreferences, { params: { id: userId }, body: preferences }),
	)
