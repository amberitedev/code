// The variables the App's build reads, on top of `vite/client`'s.
interface ImportMetaEnv {
	readonly MODRINTH_URL?: string
	readonly MODRINTH_API_BASE_URL?: string
	readonly VITE_ACCOUNT_API_URL?: string
	readonly VITE_ACCOUNT_WEB_URL?: string
	readonly VITE_TELEMETRY?: string
}
