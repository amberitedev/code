import { epochMillis } from '../../../../utils/clock.ts'
export type UpdateChannelPolicy = 'release' | 'beta' | 'alpha'

export interface ChannelVersion {
	readonly version_type: string
}

export interface DatedChannelVersion extends ChannelVersion {
	readonly date_published: string
}

export interface IdentifiableChannelVersion extends DatedChannelVersion {
	readonly id: string
}

const channelRank: Record<UpdateChannelPolicy, number> = {
	release: 0,
	beta: 1,
	alpha: 2,
}

function normalizeChannel(versionType: string): UpdateChannelPolicy {
	if (versionType === 'alpha' || versionType === 'beta') return versionType
	return 'release'
}

function effectiveUpdateChannel(
	policy: UpdateChannelPolicy,
	currentVersionType?: string | null,
): UpdateChannelPolicy {
	if (!currentVersionType) return policy

	const currentChannel = normalizeChannel(currentVersionType)
	return channelRank[currentChannel] > channelRank[policy] ? currentChannel : policy
}

function channelFallbacks(
	policy: UpdateChannelPolicy,
): readonly (readonly UpdateChannelPolicy[])[] {
	switch (policy) {
		case 'release':
			return [['release'], ['beta'], ['alpha']]
		case 'beta':
			return [['release', 'beta'], ['alpha']]
		case 'alpha':
			return [['release', 'beta', 'alpha']]
	}
}

export function allowsUpdateChannel(
	version: ChannelVersion,
	policy: UpdateChannelPolicy,
	currentVersionType?: string | null,
) {
	const effectivePolicy = effectiveUpdateChannel(policy, currentVersionType)
	const preferred = channelFallbacks(effectivePolicy)[0]
	return preferred !== undefined && preferred.includes(normalizeChannel(version.version_type))
}

export function newestEligibleUpdate<T extends IdentifiableChannelVersion>(
	versions: readonly T[],
	currentVersionId: string,
	currentPublishedAt: string | null | undefined,
	policy: UpdateChannelPolicy,
	currentVersionType?: string | null,
): T | null {
	const currentTime = currentPublishedAt ? epochMillis(currentPublishedAt) : Number.NaN
	const sortedVersions = [...versions].sort(
		(a, b) => epochMillis(b.date_published) - epochMillis(a.date_published),
	)
	const effectivePolicy = effectiveUpdateChannel(policy, currentVersionType)

	for (const versionTypes of channelFallbacks(effectivePolicy)) {
		if (
			!versions.some((version) => versionTypes.includes(normalizeChannel(version.version_type)))
		) {
			continue
		}

		return (
			sortedVersions.find((version) => {
				if (version.id === currentVersionId) return false
				if (!versionTypes.includes(normalizeChannel(version.version_type))) return false
				if (Number.isNaN(currentTime)) return true
				return epochMillis(version.date_published) > currentTime
			}) ?? null
		)
	}

	return null
}

/**
 * Picks the newest version on the most stable channels the policy allows, only falling back to
 * less stable channels when none of the preferred ones have a version.
 */
export function newestVersionForChannel<T extends DatedChannelVersion>(
	versions: readonly T[],
	policy: UpdateChannelPolicy,
): T | undefined {
	const sortedVersions = [...versions].sort(
		(a, b) => epochMillis(b.date_published) - epochMillis(a.date_published),
	)

	for (const versionTypes of channelFallbacks(policy)) {
		const version = sortedVersions.find((version) =>
			versionTypes.includes(normalizeChannel(version.version_type)),
		)
		if (version) return version
	}

	return undefined
}
