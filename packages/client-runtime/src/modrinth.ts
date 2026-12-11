import { Modrinth } from '@modrinth/api-client/effect'
import { Layer } from 'effect'

export { Modrinth, ModrinthError } from '@modrinth/api-client/effect'

/** Modrinth's API at `labrinthBaseUrl`, through upstream's client. */
export const ModrinthLive = (options: { readonly labrinthBaseUrl: string; readonly userAgent: string }) =>
	Modrinth.layer({ labrinthBaseUrl: options.labrinthBaseUrl, userAgent: options.userAgent }).pipe(
		Layer.orDie,
	)
