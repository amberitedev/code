import { type Settings, settings as settingsRoutes } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Query } from 'effect/ui'

export type AppSettings = Settings

export function serializeEnvVars(vars: [string, string][] | undefined | null): string {
	return (vars ?? []).map(([key, value]) => `${key}=${value}`).join(' ')
}

export function parseEnvVars(input: string | undefined | null): [string, string][] {
	if (!input?.trim()) {
		return []
	}

	const vars: [string, string][] = []
	for (const entry of input.trim().split(/\s+/)) {
		const separator = entry.indexOf('=')
		if (separator <= 0) {
			continue
		}
		vars.push([entry.slice(0, separator), entry.slice(separator + 1)])
	}
	return vars
}

/** The full settings object. */
export const get = Local.use((local) => local.call(settingsRoutes.getSettings))

/** Replaces the full settings object. */
export const set = (settings: AppSettings) =>
	Local.use((local) => local.call(settingsRoutes.setSettings, { body: settings }))

export const cancel_directory_change = Local.use((local) =>
	local.call(settingsRoutes.cancelDirectoryChange),
)

export const getDefaultAppDirectory = Local.use((local) =>
	local.call(settingsRoutes.getDefaultAppDirectory),
)

/** Why sandboxing cannot run on this system, or `null` when it can. */
export const getSandboxUnavailableReason = Local.use((local) =>
	local.call(settingsRoutes.getSandboxUnavailableReason),
)

/** The App's settings, which every settings screen reads (the old `appSettingsQueryOptions`). */
export class GetAppSettings extends Query.Service<GetAppSettings>()('settings/GetAppSettings', {
	success: wire<AppSettings>(),
	error: ApiCallError,
	staleTime: 0,
}) {
	static readonly layer = this.toLayer(() => retryQuery()(get))
}
