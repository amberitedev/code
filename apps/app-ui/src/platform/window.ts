import { invoke } from '@tauri-apps/api/core'
import { Effect } from 'effect'

export { getCurrentWindow } from '@tauri-apps/api/window'
export { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
export { saveWindowState, StateFlags } from '@tauri-apps/plugin-window-state'

export const showWindow = Effect.promise(() => invoke<void>('show_window'))
