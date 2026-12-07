import { Effect } from 'effect'

// PORT: platform/modrinth-client.ts (A1): `client.paste.pastes_v0.create(content, 'log')`, then
// `getUrl(key)`. Until the Modrinth client lands, the upload fails and the raw text is copied.
const createLogPaste = (_content: string): Effect.Effect<string, Error> =>
	Effect.fail(new Error('The paste client is not ported'))

/**
 * Uploads `content` to paste.modrinth.com and copies the paste's URL, or the text itself when the
 * upload fails. Succeeds with the URL, or `null` when it copied the text.
 */
export const useCopyAsPaste = () => (content: string) =>
	Effect.gen(function* () {
		const url = yield* createLogPaste(content).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.error('Failed to upload to paste.modrinth.com, copying raw text instead', error)
					return null
				}),
			),
		)
		yield* Effect.tryPromise(() => navigator.clipboard.writeText(url ?? content))
		return url
	})
