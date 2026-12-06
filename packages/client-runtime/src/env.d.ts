// What the Vite build defines; an app's own tsconfig gets the full set from `vite/client`.
interface ImportMetaEnv {
	readonly DEV: boolean
	readonly VITE_ACCOUNT_API_URL?: string
}

interface ImportMeta {
	readonly env: ImportMetaEnv
}
