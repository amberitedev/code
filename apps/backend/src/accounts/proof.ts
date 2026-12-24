import { type MinecraftProof, ProofRefused } from '@amberite/contracts/backend'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Digest from 'effect/crypto/Digest'
import * as KeyFormat from 'effect/crypto/KeyFormat'
import * as Signature from 'effect/crypto/Signature'
import * as Effect from 'effect/Effect'
import * as Base64 from 'effect/encoding/Base64'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { Bindings, Origin } from '../common/services'
import { iso } from '../common/time'
// Mojang's public keys, from https://api.minecraftservices.com/publickeys.
import published from './mojang-keys.json'

// Mojang signs with SHA-1. The player's own key signs our message with SHA-256.
const MOJANG = Signature.rsaPkcs1v15({ hash: Digest.sha1, modulusLength: 4096 })
const PLAYER = Signature.rsaPkcs1v15({ hash: Digest.sha256, modulusLength: 2048 })

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

type PublicKey = Signature.PublicKey<Signature.RsaPkcs1v15>

const mojangKey = (key: string) =>
	Effect.fromResult(Base64.decode(key)).pipe(
		Effect.flatMap((der) => KeyFormat.decodePublic(KeyFormat.spki, MOJANG, der)),
		Effect.orDie,
	)

/** Mojang's keys, imported the first time an isolate checks a proof. */
export class MojangKeys extends Context.Service<
	MojangKeys,
	Effect.Effect<{ certificates: readonly PublicKey[]; profiles: readonly PublicKey[] }>
>()('@amberite/backend/accounts/proof/MojangKeys') {
	static readonly layer = Layer.effect(
		MojangKeys,
		Effect.gen(function* () {
			const test = (yield* Bindings).TEST_MOJANG_KEY
			const extra = test ? [test] : []
			return yield* Effect.cached(
				Effect.all({
					certificates: Effect.forEach([...published.playerCertificateKeys, ...extra], mojangKey),
					profiles: Effect.forEach([...published.profilePropertyKeys, ...extra], mojangKey),
				}),
			)
		}),
	)
}

const encoder = new TextEncoder()
const refused = () =>
	new ProofRefused({ message: 'Minecraft did not confirm that this account is yours' })

/** Fails with `ProofRefused` unless one of `keys` signed `data`. */
const signedBy = Effect.fn('accounts.proof.signedBy')(function* (
	keys: readonly PublicKey[],
	signature: Uint8Array,
	data: Uint8Array,
) {
	const signatures = yield* Signature.Signature
	for (const key of keys)
		if (yield* Effect.orElseSucceed(signatures.verify(key, signature, data), () => false)) return
	return yield* refused()
})

/** What Mojang signs of a player's certificate: whose it is, until when, and the key. */
const certified = ({ id, certificate }: MinecraftProof) => {
	const data = new Uint8Array(24 + certificate.publicKey.length)
	const view = new DataView(data.buffer)
	view.setBigUint64(0, BigInt(`0x${id.replaceAll('-', '').slice(0, 16)}`))
	view.setBigUint64(8, BigInt(`0x${id.replaceAll('-', '').slice(16)}`))
	view.setBigUint64(16, BigInt(certificate.expiresAt))
	data.set(certificate.publicKey, 24)
	return data
}

const decodeTextures = Schema.decodeUnknownEffect(
	Schema.StringFromBase64.pipe(
		Schema.decodeTo(
			Schema.fromJsonString(
				Schema.Struct({
					timestamp: Schema.Int,
					profileId: Schema.String,
					profileName: Schema.String.check(Schema.isBetweenLength(1, 32)),
				}),
			),
		),
	),
)

/** The Minecraft account a proof is of, with its name and when Mojang signed that it is so. */
export const checkProof = Effect.fn('accounts.proof.checkProof')(function* (proof: MinecraftProof) {
	const { id, signedAt, signature, certificate, profile } = proof
	const now = yield* Clock.currentTimeMillis
	if (signedAt < now - 5 * MINUTE || signedAt > now + MINUTE || certificate.expiresAt <= now)
		return yield* refused()
	const mojang = yield* yield* MojangKeys
	yield* signedBy(mojang.certificates, certificate.signature, certified(proof))

	const player = yield* KeyFormat.decodePublic(KeyFormat.spki, PLAYER, certificate.publicKey).pipe(
		Effect.mapError(refused),
	)
	// The origin keeps another backend from using it. The fixed end is because Minecraft 1.19 lets a
	// server have this key sign bytes the server chose, followed by random ones.
	const message = ['amberite sign-in', yield* Origin, id, signedAt, 'end of amberite sign-in'].join(
		'\n',
	)
	yield* signedBy([player], signature, encoder.encode(message))

	yield* signedBy(mojang.profiles, profile.signature, encoder.encode(profile.value))
	const textures = yield* Effect.mapError(decodeTextures(profile.value), refused)
	// Mojang keeps a freed name for its last owner for weeks, so a day-old one is still theirs.
	if (textures.profileId !== id.replaceAll('-', '') || textures.timestamp < now - DAY)
		return yield* refused()
	return { id, name: textures.profileName, named: iso(textures.timestamp) }
})
export type ProvenAccount = Effect.Success<ReturnType<typeof checkProof>>
