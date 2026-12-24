import { describe, expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'

import { githubReleases } from './github.ts'

const release = (tag_name: string, ...files: ReadonlyArray<string>) => ({
	tag_name,
	draft: false,
	assets: files.map((name) => ({ name, browser_download_url: `https://files/${name}`, size: 1 })),
})

const pages = [
	Array.from({ length: 100 }, (_, i) => release(`copal-v2.0.0-beta.${i}`, 'copal-linux-x64')),
	[
		// Published, with its files still uploading.
		release('v1.11.0'),
		release('v1.9.0', 'Amberite_1.9.0_x64-setup.exe'),
		release('v1.10.0', 'Amberite_1.10.0_x64-setup.exe'),
		release('copal-v1.2.0', 'copal-linux-x64'),
	],
]

const github = HttpClient.make((request, url) =>
	Effect.succeed(
		HttpClientResponse.fromWeb(
			request,
			Response.json(pages[Number(url.searchParams.get('page')) - 1]),
		),
	),
)

describe('githubReleases', () => {
	it.effect('finds the newest stable release with files, however many betas came after it', () =>
		Effect.gen(function* () {
			const { app, core } = yield* githubReleases

			expect(app?.version).toBe('1.10.0')
			expect(app?.files.map((file) => file.name)).toEqual(['Amberite_1.10.0_x64-setup.exe'])
			expect(core?.version).toBe('1.2.0')
		}).pipe(Effect.provideService(HttpClient.HttpClient, github)),
	)
})
