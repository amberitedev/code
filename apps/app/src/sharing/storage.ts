import type { ShareStorage } from '@amberite/contracts/backend'

const SHARE_COLORS = ['bg-brand', 'bg-blue', 'bg-purple', 'bg-red', 'bg-gray']

/**
 * The shares that use the allowance, largest first, each with the color it has in every storage
 * bar. The rest are only on the owner's own Cores.
 */
export const countedShares = (storage: ShareStorage) =>
	storage.shares
		.filter((share) => share.counted)
		.toSorted((a, b) => b.used - a.used)
		.map((share, index) => ({
			...share,
			color: SHARE_COLORS[index % SHARE_COLORS.length] ?? 'bg-gray',
		}))
