/** Someone as the backend describes them. `username` is their main Minecraft account's name. */
interface Named {
	readonly username: string
	readonly displayName: string | null
}

/** The name to show for someone. */
export const nameOf = ({ username, displayName }: Named) => displayName ?? username

/**
 * Their Minecraft name when they go by another one, or null. Display names are not unique, so
 * friend requests and invites show it too.
 */
export const minecraftNameOf = ({ username, displayName }: Named) =>
	displayName === null || displayName === username ? null : username
