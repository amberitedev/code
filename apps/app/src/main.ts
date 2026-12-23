import './styles.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { Clients } from './clients.ts'
import { mountApp } from './mount.ts'

Layer.launch(mountApp(Clients)).pipe(Effect.runFork)

// A dev tab reloads when its App starts again (`dev-tabs.ts`). The App's own window started with it.
import.meta.hot?.on('amberite:app-restarted', (hostname: string) => {
	if (hostname === location.hostname && !('__TAURI_INTERNALS__' in globalThis)) location.reload()
})
