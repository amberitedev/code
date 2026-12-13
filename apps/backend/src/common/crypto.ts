import * as Clock from 'effect/Clock'
import * as Digest from 'effect/crypto/Digest'
import * as Kdf from 'effect/crypto/Kdf'
import * as Mac from 'effect/crypto/Mac'
import * as Password from 'effect/crypto/Password'
import * as SecureRandom from 'effect/crypto/SecureRandom'
import * as Signature from 'effect/crypto/Signature'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

// Workers refuses PBKDF2 above 100,000 iterations, and each one is CPU a sign-in pays for.
export const PASSWORD = Kdf.pbkdf2({ hash: Digest.sha256, iterations: 100_000 })

/** Effect's WebCrypto services, which every request may use. */
export const cryptoServices = Layer.mergeAll(
	Digest.layerWebCrypto,
	Mac.layerWebCrypto,
	Signature.layerWebCrypto,
	Password.layer({ algorithm: PASSWORD }).pipe(Layer.provide(Kdf.layerWebCrypto)),
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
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

export const hashPassword = Effect.fn('crypto.hashPassword')(function* (password: string) {
	return yield* Effect.orDie((yield* Password.Password).hash(password))
})

// Verified when an account has no readable hash, so a missing one takes as long as a wrong one.
const NO_PASSWORD = Password.encode({
	algorithm: PASSWORD,
	salt: new Uint8Array(16),
	hash: new Uint8Array(32),
})

export const checkPassword = Effect.fn('crypto.checkPassword')(function* (
	password: string,
	stored: string | null,
) {
	const readable = stored !== null && (yield* Effect.isSuccess(Password.decode(stored)))
	const valid = yield* Effect.orDie(
		(yield* Password.Password).verify(password, readable ? stored : NO_PASSWORD),
	)
	return readable && valid
})

export const totpSecret = randomChars(BASE32, 32)

/** The TOTP step `code` is valid for, one step either side of now, or null. */
export const totpCounter = Effect.fn('crypto.totpCounter')(function* (
	secret: string,
	code: string,
) {
	if (!/^\d{6}$/.test(code)) return null
	let bits = 0,
		accumulator = 0
	const decoded: number[] = []
	for (const char of secret) {
		accumulator = (accumulator << 5) | BASE32.indexOf(char)
		bits += 5
		if (bits >= 8) {
			bits -= 8
			decoded.push((accumulator >> bits) & 255)
		}
	}
	const mac = yield* Mac.Mac
	const key = yield* Effect.orDie(Mac.key(Mac.hmacSha1, new Uint8Array(decoded)))
	const current = Math.floor((yield* Clock.currentTimeMillis) / 30000)
	for (const counter of [current - 1, current, current + 1]) {
		const input = new Uint8Array(8)
		new DataView(input.buffer).setBigUint64(0, BigInt(counter))
		const hash = yield* Effect.orDie(mac.sign(key, input))
		const offset = hash[19] & 15
		const value =
			((hash[offset] & 127) << 24) |
			(hash[offset + 1] << 16) |
			(hash[offset + 2] << 8) |
			hash[offset + 3]
		if (String(value % 1000000).padStart(6, '0') === code) return counter
	}
	return null
})
