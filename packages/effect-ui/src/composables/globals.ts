import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { ModrinthClient } from '../providers/api-client.ts'

/** Modrinth's public settings (`Labrinth.Globals.Internal.Globals`). */
export interface Globals {
	readonly tax_compliance_thresholds: Readonly<Record<string, number>>
	readonly captcha_enabled: boolean
	readonly max_project_icon_size: number
	readonly max_user_icon_size: number
	readonly max_organization_icon_size: number
	readonly max_collection_icon_size: number
	readonly max_oauth_client_icon_size: number
	readonly max_gallery_image_size: number
}

/**
 * `useGlobals()`: Modrinth's settings, kept 5 minutes. Read it with
 * `globalsData(h.queries.globals)` for what the old `data` gave.
 */
export class GetGlobals extends Query.Service<GetGlobals>()('auth-globals', {
	success: Schema.declare(
		(input: unknown): input is Globals => typeof input === 'object' && input !== null,
	),
	error: ApiCallError,
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(ModrinthClient, (client) => () => client.labrinth<Globals>('/_internal/globals')),
	)
}

/** The old `data`: what loaded, with `captcha_enabled` true until it says otherwise. */
export const globalsData = (globals: Partial<Globals> | undefined) => ({
	...globals,
	captcha_enabled: globals?.captcha_enabled ?? true,
})
