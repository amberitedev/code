import '../base/FloatingActionBar.css'

import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import type { Html } from 'effect/ui/html'

import { Button } from '../base/buttons/Button.ts'

/**
 * The bar over a settings page's end while something on it is unsaved. It is the last child of a
 * full-height flex column, such as a page of a `TabbedModal` with `fillsHeight`. With `power`, a
 * second button also starts or restarts the server.
 */
export const SaveBanner = <M>(
	h: Html.H<M>,
	{
		saving,
		onReset,
		onSave,
		power,
	}: {
		readonly saving: boolean
		readonly onReset: M
		readonly onSave: M
		readonly power?: {
			readonly stopped: boolean
			/** The server is on its way up or down, so it takes no other order. */
			readonly transitioning: boolean
			readonly onSave: M
		}
	},
) =>
	h.div
		.key('save-banner')
		.class(
			'floating-action-bar sticky bottom-3 z-20 -mx-2 -mb-3 mt-auto pt-6 drop-shadow-2xl sm:mx-0',
		)
		.children(
			h.div
				.attrs({ role: 'toolbar', 'aria-label': 'Unsaved changes' })
				.class(
					'relative flex w-full items-center gap-1.5 overflow-clip rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)]',
				)
				.children(
					h.p.class('m-0 text-sm font-semibold md:text-base').children('You have unsaved changes.'),
					h.div.class('ml-auto flex gap-2').children(
						Button(h, { type: 'quiet', disabled: saving })
							.on('click', onReset)
							.children(HistoryIcon(h).attr('aria-hidden', 'true'), 'Reset'),
						Button(h, {
							...(power === undefined ? { type: 'colored', color: 'brand' } : { type: 'base' }),
							disabled: saving,
						})
							.on('click', onSave)
							.children(SaveIcon(h).attr('aria-hidden', 'true'), saving ? 'Saving...' : 'Save'),
						power !== undefined &&
							Button(h, {
								type: 'colored',
								color: 'brand',
								disabled: saving || power.transitioning,
							})
								.on('click', power.onSave)
								.children(
									saving
										? 'Saving...'
										: power.transitioning
											? power.stopped
												? 'Starting...'
												: 'Restarting...'
											: power.stopped
												? 'Save & start'
												: 'Save & restart',
								),
					),
				),
		)
