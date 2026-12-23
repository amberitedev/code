import * as NodeCrypto from 'node:crypto'

const pair = (modulusLength) => NodeCrypto.generateKeyPairSync('rsa', { modulusLength })
const spki = (key) => key.export({ type: 'spki', format: 'der' })
const plain = (id) => id.replaceAll('-', '')

/** The private key a made-up Mojang signs with, as PEM. Takes a second or two. */
export const mojangKey = () => pair(4096).privateKey.export({ type: 'pkcs8', format: 'pem' })

/**
 * A Mojang that signs what it is asked to, with `privateKey`. Its `key` is the backend's
 * `TEST_MOJANG_KEY`.
 */
export function fakeMojang(privateKey = mojangKey()) {
	const player = pair(2048)
	const sign = (data) => NodeCrypto.sign('sha1', data, privateKey)

	/** The certificate of player `id`'s chat key, which is the same for every player here. */
	const certificate = (id, expiresAt) => {
		const publicKey = spki(player.publicKey)
		const head = Buffer.alloc(24)
		head.write(plain(id), 'hex')
		head.writeBigUInt64BE(BigInt(expiresAt), 16)
		return { publicKey, expiresAt, signature: sign(Buffer.concat([head, publicKey])) }
	}

	/** The signed `textures` property of a player's profile. */
	const textures = ({ id, name }, timestamp) => {
		const value = Buffer.from(
			JSON.stringify({
				timestamp,
				profileId: plain(id),
				profileName: name,
				signatureRequired: true,
				textures: {},
			}),
		).toString('base64')
		return { value, signature: sign(Buffer.from(value)) }
	}

	return {
		key: spki(NodeCrypto.createPublicKey(privateKey)).toString('base64'),
		playerKey: player.privateKey.export({ type: 'pkcs1', format: 'pem' }),
		certificate,
		textures,
		/** The `MinecraftProof` the App makes for a player signed in to Minecraft. */
		prove(
			{ id, name },
			{
				origin = 'http://localhost',
				// Milliseconds from now, negative for the past.
				signed = 0,
				expires = 3_600_000,
				named = 0,
				certified = id,
				profileId = id,
			} = {},
		) {
			// oxlint-disable-next-line eslint/no-restricted-properties -- the backend checks a proof's age by the real clock.
			const now = Date.now()
			const signedAt = now + signed
			const message = ['amberite sign-in', origin, id, signedAt, 'end of amberite sign-in']
			const certificateOf = certificate(certified, now + expires)
			const profile = textures({ id: profileId, name }, now + named)
			return {
				id,
				signedAt,
				signature: new Uint8Array(
					NodeCrypto.sign('sha256', Buffer.from(message.join('\n')), player.privateKey),
				),
				certificate: {
					publicKey: new Uint8Array(certificateOf.publicKey),
					expiresAt: certificateOf.expiresAt,
					signature: new Uint8Array(certificateOf.signature),
				},
				profile: { value: profile.value, signature: new Uint8Array(profile.signature) },
			}
		},
	}
}

/** A Minecraft account's id, the same for the same `name`. */
export const minecraftId = (name) =>
	NodeCrypto.createHash('sha256')
		.update(name)
		.digest('hex')
		.replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5')
