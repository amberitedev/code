/** The link that joins a share, on Amberite's account site, which opens it in the App. */
export const inviteUrl = (inviteId: string) => {
	const site = import.meta.env.VITE_ACCOUNT_WEB_URL || import.meta.env.VITE_ACCOUNT_API_URL || ''
	return `${site.replace(/\/$/, '')}/share/${encodeURIComponent(inviteId)}`
}
