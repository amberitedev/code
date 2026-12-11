import { platformFetch } from '@amberite/client-runtime/backend'
import { Boot } from '@amberite/client-runtime/local'
import { ApiCallError, type ErrorCode } from '@amberite/shared/errors'
import { Effect } from 'effect'

import { config } from '../config.ts'

// The old App's one `apiClient` is split by server: `Local` for the App, `Backend` for accounts,
// users and sharing, `Cores` for servers (all in `@amberite/client-runtime`). What is left is
// Modrinth's own API, which upstream's client reached without the account's session.

/** Modrinth's error answer, `{ error, description }`. */
const isErrorAnswer = (body: unknown): body is { error: ErrorCode; description: string } =>
	typeof body === 'object' &&
	body !== null &&
	'error' in body &&
	typeof body.error === 'string' &&
	'description' in body &&
	typeof body.description === 'string'

/**
 * A request to Modrinth's API (labrinth) at `path`, such as `/v3/report`. Its answer is trusted
 * as `A`, as upstream's client trusted it.
 */
export const labrinth = <A>(path: string, init: { method?: string; body?: unknown } = {}) =>
	Effect.gen(function* () {
		const { version } = yield* Boot
		const headers: Record<string, string> = { 'User-Agent': `amberite/${version}` }
		if (init.body !== undefined) headers['Content-Type'] = 'application/json'
		const response = yield* Effect.tryPromise({
			try: (signal) =>
				platformFetch(config.labrinthBaseUrl + path, {
					method: init.method ?? 'GET',
					headers,
					body: init.body === undefined ? null : JSON.stringify(init.body),
					signal,
				}),
			catch: () => ApiCallError.of(0, 'network_error', 'Could not reach Modrinth'),
		})
		const body: unknown = yield* Effect.promise(() =>
			response.text().then((text) => {
				try {
					return JSON.parse(text)
				} catch {
					return text
				}
			}),
		)
		if (response.ok) return body as A
		return yield* Effect.fail(
			isErrorAnswer(body)
				? ApiCallError.of(response.status, body.error, body.description)
				: ApiCallError.of(response.status, 'unknown', `Modrinth answered ${response.status}`),
		)
	})
