import './splash.css'

import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import type { Startup, StartupFailure } from '@amberite/contracts/desktop'
import type { Html } from 'effect/ui/html'

import AppLogo from './app-logo.svg?view'

const messages = defineMessages({
	startFailed: { id: 'app.splash.start-failed', defaultMessage: 'Amberite could not start' },
	moveNoSpace: {
		id: 'app.splash.directory-move-no-space',
		defaultMessage:
			'Its data folder was being moved, and the new drive does not have enough space.',
	},
	movePermissionDenied: {
		id: 'app.splash.directory-move-permission-denied',
		defaultMessage: 'Its data folder was being moved somewhere Amberite is not allowed to write.',
	},
	moveFailed: {
		id: 'app.splash.directory-move-failed',
		defaultMessage: 'Its data folder could not be moved.',
	},
	cancelMove: {
		id: 'app.splash.cancel-directory-change',
		defaultMessage: 'Cancel directory change',
	},
})

const describe = (intl: VIntl, reason: StartupFailure) => {
	switch (reason._tag) {
		case 'DirectoryMoveNoSpace':
			return intl.formatMessage(messages.moveNoSpace)
		case 'DirectoryMovePermissionDenied':
			return intl.formatMessage(messages.movePermissionDenied)
		case 'DirectoryMoveFailed':
			return intl.formatMessage(messages.moveFailed)
		case 'Unknown':
			return reason.detail
	}
}

/**
 * What the window shows until the App has started: the wordmark over the cube, with a bar while it
 * starts, or why it failed and a way to try again. A failed move of the data folder can also be
 * called off, which starts the App on the old folder.
 */
export const Splash = <M>(
	h: Html.H<M>,
	{
		intl,
		startup,
		onRetry,
		onCancelMove,
	}: {
		readonly intl: VIntl
		readonly startup: Exclude<Startup, { readonly _tag: 'Ready' }>
		readonly onRetry: M
		readonly onCancelMove: M
	},
) =>
	h.div.class('splash-screen fixed inset-0 z-[10000]').children(
		h.div
			.class(
				'absolute z-[9998] flex h-screen w-full flex-col items-center justify-center gap-4 text-contrast',
			)
			.attr('data-tauri-drag-region', '')
			.children(
				AppLogo(h).class('h-9 w-fit text-contrast').attr('data-tauri-drag-region', ''),
				startup._tag === 'Starting'
					? h.div
							.class('h-2 w-full max-w-80 overflow-hidden rounded-lg bg-button-bg')
							.attrs({ role: 'progressbar', 'aria-label': 'Starting' })
							.children(h.div.class('splash-progress h-full bg-brand'))
					: h.div
							.class('flex max-w-120 flex-col items-center gap-3 text-center')
							.attr('role', 'alert')
							.children(
								h.p.class('m-0 font-semibold').children(intl.formatMessage(messages.startFailed)),
								h.p.class('m-0 text-secondary').children(describe(intl, startup.reason)),
								h.div
									.class('flex gap-2')
									.children(
										Button(h, { type: 'colored', color: 'brand' })
											.on('click', onRetry)
											.children(intl.formatMessage(commonMessages.retryButton)),
										startup.reason._tag !== 'Unknown' &&
											Button(h, { type: 'colored', color: 'red' })
												.on('click', onCancelMove)
												.children(intl.formatMessage(messages.cancelMove)),
									),
							),
			),
		h.div
			.class('splash-gradient absolute z-[9997] h-screen w-screen')
			.attr('data-tauri-drag-region', ''),
		h.div.class('splash-cube absolute top-1/2 left-1/2 z-[9996] bg-bg'),
		h.div.class('absolute inset-0 z-[9995] bg-bg'),
	)
