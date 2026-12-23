import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { afterEach, expect, vi } from 'vitest'

import { copyAsPaste } from './paste.ts'

afterEach(() => vi.unstubAllGlobals())

/** Copies `list` with mclo.gs answering `answer`, and returns what reached the clipboard. */
const copied = (answer: () => Response) =>
	Effect.gen(function* () {
		const writeText = vi.fn(async (_text: string) => {})
		vi.stubGlobal('navigator', { clipboard: { writeText } })
		const url = yield* copyAsPaste('list').pipe(
			Effect.provideService(
				HttpClient.HttpClient,
				HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, answer()))),
			),
		)
		return { url, clipboard: writeText.mock.calls.flat() }
	})

it.effect('copies the link when the list uploads, and the list itself when it does not', () =>
	Effect.gen(function* () {
		const link = 'https://mclo.gs/abc'
		expect(yield* copied(() => Response.json({ success: true, url: link }))).toEqual({
			url: link,
			clipboard: [link],
		})
		// mclo.gs answers a refused upload with 200 and no link.
		expect(yield* copied(() => Response.json({ success: false, error: 'too large' }))).toEqual({
			url: null,
			clipboard: ['list'],
		})
	}),
)
