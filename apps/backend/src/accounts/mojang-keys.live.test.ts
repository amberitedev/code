import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { FetchHttpClient, HttpClient, HttpClientResponse } from 'effect/http'
import { expect, it } from 'vite-plus/test'

import saved from './mojang-keys.json'

const Keys = Schema.Array(Schema.Struct({ publicKey: Schema.String }))
const Published = Schema.Struct({ playerCertificateKeys: Keys, profilePropertyKeys: Keys })

// Nobody can sign in with a key Mojang added since. When this fails, copy the new ones over.
it('the saved keys are the ones Mojang publishes', async () => {
	const published = await HttpClient.get('https://api.minecraftservices.com/publickeys').pipe(
		Effect.flatMap(HttpClientResponse.schemaBodyJson(Published)),
		Effect.provide(FetchHttpClient.layer),
		Effect.runPromise,
	)
	const sorted = (keys: typeof Keys.Type) => keys.map(({ publicKey }) => publicKey).sort()
	expect({
		playerCertificateKeys: [...saved.playerCertificateKeys].sort(),
		profilePropertyKeys: [...saved.profilePropertyKeys].sort(),
	}).toEqual({
		playerCertificateKeys: sorted(published.playerCertificateKeys),
		profilePropertyKeys: sorted(published.profilePropertyKeys),
	})
})
