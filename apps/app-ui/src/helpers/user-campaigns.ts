// Modrinth's Pride 2026 donation; our backend never has one.
type Pride26Campaign = { has_badge?: boolean } | null | undefined

export function hasPride26Badge(campaign: Pride26Campaign) {
	return campaign?.has_badge === true
}
