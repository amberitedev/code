import { localFiles } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'

/** Keeps `@tauri-apps/plugin-fs`'s name. Reads any file on the App's computer. */
export const readFile = (path: string) =>
	Local.use((local) => local.call(localFiles.readLocalFile, { query: { path } })).pipe(
		Effect.flatMap((response) =>
			Effect.tryPromise({
				try: async () => new Uint8Array(await response.arrayBuffer()),
				catch: () => ApiCallError.of(0, 'network_error', `Could not read ${path}`),
			}),
		),
	)

export const statFile = (path: string) =>
	Local.use((local) => local.call(localFiles.statLocalFile, { query: { path } }))
