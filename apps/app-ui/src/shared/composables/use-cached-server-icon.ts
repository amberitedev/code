import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'

/**
 * A server's icon: the one drawn from its icon editor config, else its uploaded image, else the
 * default Minecraft server icon.
 * PORT: packages/ui/src/composables/use-server-icon.ts `useServerIcon(serverId)` and
 * use-generated-icon-src.ts `useGeneratedIconSrc(config)` give `generatedSrc` and `image`.
 */
export function useCachedServerIcon(icon: {
	readonly generatedSrc?: string | undefined
	readonly image?: string | null | undefined
}): string {
	return icon.generatedSrc ?? icon.image ?? MinecraftServerIcon
}
