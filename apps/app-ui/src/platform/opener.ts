import { desktop } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'

/** Keeps `@tauri-apps/plugin-opener`'s name. The link opens on the App's desktop. */
export const openUrl = (url: string | URL) =>
	Local.use((local) => local.call(desktop.openUrl, { body: { url: String(url) } }))
