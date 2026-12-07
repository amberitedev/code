import { desktop, type DialogFilter } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'

// `open` and `save` keep `@tauri-apps/plugin-dialog`'s names and shapes. The App shows the dialog
// on its desktop, from the native window or a tab.

export interface OpenDialogOptions {
	title?: string
	defaultPath?: string
	directory?: boolean
	multiple?: boolean
	filters?: DialogFilter[]
}

export interface SaveDialogOptions {
	title?: string
	defaultPath?: string
	filters?: DialogFilter[]
}

export type OpenDialogReturn<T extends OpenDialogOptions> = T['multiple'] extends true
	? string[] | null
	: string | null

export const open = <T extends OpenDialogOptions>(options?: T) =>
	Local.use((local) =>
		local.call(desktop.pickFiles, {
			body: {
				title: options?.title ?? null,
				default_path: options?.defaultPath ?? null,
				directory: options?.directory ?? false,
				multiple: options?.multiple ?? false,
				filters: options?.filters ?? [],
			},
		}),
	).pipe(
		Effect.map(
			(paths) => (options?.multiple ? paths : (paths?.[0] ?? null)) as OpenDialogReturn<T>,
		),
	)

export const save = (options?: SaveDialogOptions) =>
	Local.use((local) =>
		local.call(desktop.pickSavePath, {
			body: {
				title: options?.title ?? null,
				default_path: options?.defaultPath ?? null,
				filters: options?.filters ?? [],
			},
		}),
	)
