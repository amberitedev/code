import type { SandboxOverrides, SandboxSettings } from '@amberite/contracts/engine'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'

/**
 * Whether an install should offer the sandbox: the `sandbox_install_ctas` flag is on, this computer
 * can sandbox, and the instance (or the App default) never sandboxes. The caller reads
 * `SandboxUnavailableReason` and `GetAppSettings` (its `sandbox` is `defaults`) as queries.
 */
// PORT: composables/use-app-settings.ts `getFeatureFlag` gives `featureFlag` once ported.
export function offerSandbox({
	featureFlag,
	defaults,
	unavailableReason,
	overrides,
}: {
	readonly featureFlag: boolean
	readonly defaults: SandboxSettings | undefined
	readonly unavailableReason: AsyncResult.AsyncResult<string | null, unknown>
	readonly overrides?: SandboxOverrides | null | undefined
}): boolean {
	if (!featureFlag || !defaults || !AsyncResult.isSuccess(unavailableReason)) return false
	if (Option.getOrNull(AsyncResult.value(unavailableReason))) return false
	return (overrides?.mode ?? defaults.mode) === 'never'
}
