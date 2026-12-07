import { social, type UserUpdate } from '@amberite/contracts/backend'
import { Backend } from '@amberite/client-runtime/backend'

// Users live on our backend, which serves the routes upstream's client sent to labrinth.

// Converts user profile links from rendered Markdown/any dynamic content into app routes.
export function parse_modrinth_user_link(href: string): string | null {
	try {
		const url = new URL(href)
		if (url.hostname !== 'modrinth.com' && url.hostname !== 'www.modrinth.com') return null

		const [kind, user, tab, ...rest] = url.pathname.split('/').filter(Boolean)
		if (kind?.toLowerCase() !== 'user' || !user || rest.length > 0) return null

		const path = `/user/${encodeURIComponent(decodeURIComponent(user))}`
		const route = tab ? `${path}/${encodeURIComponent(decodeURIComponent(tab))}` : path
		return `${route}?source=modrinth`
	} catch {
		return null
	}
}

export const search_user = (query: string) =>
	Backend.use((backend) => backend.call(social.SearchUsers, { query: { query } }))

export const get_user_profile = (userId: string) =>
	Backend.use((backend) => backend.call(social.GetUser, { params: { id: userId } }))

export const get_user_projects = (userId: string) =>
	Backend.use((backend) => backend.call(social.ListUserProjects, { params: { id: userId } }))

export const get_user_organizations = (userId: string) =>
	Backend.use((backend) => backend.call(social.ListUserOrganizations, { params: { id: userId } }))

export const get_user_collections = (userId: string) =>
	Backend.use((backend) => backend.call(social.ListUserCollections, { params: { id: userId } }))

export const patch_user = (userId: string, patch: UserUpdate) =>
	Backend.use((backend) => backend.call(social.EditUser, { params: { id: userId }, body: patch }))

export const change_user_avatar = (userId: string, image: Uint8Array, extension: string) =>
	Backend.use((backend) =>
		backend.call(social.ChangeAvatar, {
			params: { id: userId },
			query: { ext: extension },
			body: new Blob([image.slice()]),
		}),
	)

export const delete_user_avatar = (userId: string) =>
	Backend.use((backend) => backend.call(social.RemoveAvatar, { params: { id: userId } }))

export const block_user = (userId: string) =>
	Backend.use((backend) => backend.call(social.BlockUser, { params: { id: userId } }))

export const unblock_user = (userId: string) =>
	Backend.use((backend) => backend.call(social.UnblockUser, { params: { id: userId } }))

export const get_blocked_users = Backend.use((backend) => backend.call(social.ListBlocks))
