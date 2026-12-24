import * as Digest from 'effect/crypto/Digest'
import * as Mac from 'effect/crypto/Mac'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Signature from 'effect/crypto/Signature'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

/** Effect's WebCrypto services, which every request may use. */
export const cryptoServices = Layer.mergeAll(
	Digest.layerWebCrypto,
	Mac.layerWebCrypto,
	Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const encoder = new TextEncoder()

/** `length` characters drawn uniformly from `alphabet`. */
export const randomChars = (alphabet: string, length: number) =>
	Effect.flatMap(SecureRandom.SecureRandom, (random) =>
		Effect.map(
			Effect.replicateEffect(random.intBetween(0, alphabet.length, { halfOpen: true }), length),
			(indexes) => indexes.map((index) => alphabet[index]).join(''),
		),
	)

export const randomId = (length = 8) => randomChars(BASE62, length)

/** SHA-256 of `value`, as lowercase hex. */
export const digest = (value: string) =>
	Effect.flatMap(Digest.Digest, (digests) =>
		digests.digestHex(Digest.sha256, encoder.encode(value)),
	)
