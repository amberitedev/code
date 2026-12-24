import type { MinecraftProof } from '@amberite/contracts/backend'

export function mojangKey(): string
export function fakeMojang(privateKey?: string): {
	key: string
	playerKey: string
	certificate(
		id: string,
		expiresAt: number,
	): { publicKey: Buffer; expiresAt: number; signature: Buffer }
	textures(
		player: { id: string; name: string },
		timestamp: number,
	): { value: string; signature: Buffer }
	prove(player: { id: string; name: string }, options?: { origin?: string }): MinecraftProof
}
export function minecraftId(name: string): string
