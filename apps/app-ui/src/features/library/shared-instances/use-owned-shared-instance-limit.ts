/**
 * How many shared instances the account may own. Dormant upstream feature: the backend has no
 * owned-share cap and serves no `/instances/limits`, so the old query never asked and the limit is
 * never reached. No query is declared until there is a route to ask.
 */
export const ownedSharedInstanceLimit = { max: null, limitReached: false } as const
