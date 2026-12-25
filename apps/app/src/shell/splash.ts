import './splash.css'

import { Button } from '@amberite/ui/components/base/buttons/Button'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import type { Startup, StartupFailure } from '@amberite/contracts/desktop'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

import { DebugInformation } from '../troubleshooting/DebugInformation.ts'

const messages = defineMessages({
	startFailed: { id: 'app.splash.start-failed', defaultMessage: 'Error initializing Amberite' },
	startFailedText: {
		id: 'app.splash.start-failed-text',
		defaultMessage:
			'Amberite failed to load correctly. This may be because of a corrupted file, or because the app is missing crucial files.',
	},
	mayFix: {
		id: 'app.splash.may-fix',
		defaultMessage: 'You may be able to fix it through one of the following ways:',
	},
	fixConnection: {
		id: 'app.splash.fix-connection',
		defaultMessage: 'Ensuring you are connected to the internet, then try restarting the app.',
	},
	fixRedownload: { id: 'app.splash.fix-redownload', defaultMessage: 'Redownloading the app.' },
	moveTitle: {
		id: 'app.splash.directory-move-title',
		defaultMessage: 'Could not change app directory',
	},
	moveNoSpaceTitle: {
		id: 'app.splash.directory-move-no-space-title',
		defaultMessage: 'Not enough space',
	},
	moveNoSpace: {
		id: 'app.splash.directory-move-no-space',
		defaultMessage:
			'It looks like there is not enough space on the disk containing the directory you selected. Please free up some space and try again or cancel the directory change.',
	},
	movePermissionDeniedTitle: {
		id: 'app.splash.directory-move-permission-denied-title',
		defaultMessage: 'Change directory permissions',
	},
	movePermissionDenied: {
		id: 'app.splash.directory-move-permission-denied',
		defaultMessage:
			'It looks like Amberite is unable to write to the directory you selected. Please adjust the permissions of the directory and try again or cancel the directory change.',
	},
	moveFailed: {
		id: 'app.splash.directory-move-failed',
		defaultMessage:
			'Amberite is unable to migrate to the new directory you selected. Please try again or cancel the directory change.',
	},
	retryMove: {
		id: 'app.splash.retry-directory-change',
		defaultMessage: 'Retry directory change',
	},
	cancelMove: {
		id: 'app.splash.cancel-directory-change',
		defaultMessage: 'Cancel directory change',
	},
})

/** Modrinth's words for each failure, from its error dialog. */
const describe = <M>(h: Html.H<M>, { formatMessage: t }: VIntl, reason: StartupFailure) => {
	switch (reason._tag) {
		case 'DirectoryMoveNoSpace':
			return [h.h3.children(t(messages.moveNoSpaceTitle)), h.p.children(t(messages.moveNoSpace))]
		case 'DirectoryMovePermissionDenied':
			return [
				h.h3.children(t(messages.movePermissionDeniedTitle)),
				h.p.children(t(messages.movePermissionDenied)),
			]
		case 'DirectoryMoveFailed':
			return [h.p.children(t(messages.moveFailed))]
		case 'Unknown':
			return [
				h.p.children(t(messages.startFailedText)),
				h.p.children(t(messages.mayFix)),
				h.ul.children(
					h.li.children(t(messages.fixConnection)),
					h.li.children(t(messages.fixRedownload)),
				),
			]
	}
}

/**
 * Why the App did not start, with a way to try again. It looks like Modrinth's error dialog but is
 * not one, since a dialog would make the window's own controls inert.
 */
const StartFailed = <M>(
	h: Html.H<M>,
	{
		intl,
		reason,
		onRetry,
		onCancelMove,
	}: {
		readonly intl: VIntl
		readonly reason: StartupFailure
		readonly onRetry: M
		readonly onCancelMove: M
	},
) => {
	const unknown = reason._tag === 'Unknown' ? reason : null
	return h.div
		.class(
			'flex max-h-[calc(100vh-6rem)] max-w-[calc(100vw-2rem)] flex-col rounded-2xl border border-solid border-surface-5 bg-bg-raised text-primary',
		)
		.attr('role', 'alert')
		.children(
			h.div
				.class('border-0 border-b-[1px] border-solid border-surface-5 p-6')
				.children(
					h.h2
						.class('m-0 text-2xl font-semibold text-contrast')
						.children(
							intl.formatMessage(unknown === null ? messages.moveTitle : messages.startFailed),
						),
				),
			h.div
				.class('min-h-0 overflow-y-auto p-6')
				.children(
					h.div
						.class('flex max-w-[550px] flex-col gap-3')
						.children(
							h.div
								.class('markdown-body')
								.children(
									...describe(h, intl, reason),
									unknown === null &&
										h.div
											.class('flex items-center justify-center gap-2 p-2')
											.children(
												Button(h)
													.on('click', onRetry)
													.children(UpdatedIcon(h), intl.formatMessage(messages.retryMove)),
												Button(h, { type: 'colored', color: 'red' })
													.on('click', onCancelMove)
													.children(XIcon(h), intl.formatMessage(messages.cancelMove)),
											),
								),
							unknown !== null &&
								h.div
									.class('flex items-center gap-2')
									.children(
										Button(h, { type: 'colored', color: 'brand' })
											.on('click', onRetry)
											.children(UpdatedIcon(h), intl.formatMessage(commonMessages.retryButton)),
									),
							unknown !== null &&
								DebugInformation(h, { key: 'debug', props: { text: unknown.detail, open: true } }),
						),
				),
		)
}

/**
 * What the window shows until the App has started: the wordmark over the cube, with a bar while it
 * starts, or only why it failed. A failed move of the data folder can also be called off, which
 * starts the App on the old folder.
 */
export const Splash = <M>(
	h: Html.H<M>,
	{
		startup,
		...failure
	}: {
		readonly intl: VIntl
		readonly startup: Exclude<Startup, { readonly _tag: 'Ready' }>
		readonly onRetry: M
		readonly onCancelMove: M
	},
) => {
	const starting = startup._tag === 'Starting'
	return h.div.class('splash-screen fixed inset-0 z-[10000]').children(
		h.div
			.class(
				'absolute z-[9998] flex h-screen w-full flex-col items-center justify-center gap-4 text-contrast',
			)
			.attr('data-tauri-drag-region', '')
			.children(
				starting &&
					h.span
						.class('text-4xl font-extrabold leading-9 tracking-tight text-contrast')
						.attr('data-tauri-drag-region', '')
						.children('amberite'),
				starting
					? h.div
							.class('h-2 w-full max-w-80 overflow-hidden rounded-lg bg-button-bg')
							.attrs({ role: 'progressbar', 'aria-label': 'Starting' })
							.children(h.div.class('splash-progress h-full bg-brand'))
					: StartFailed(h, { ...failure, reason: startup.reason }),
			),
		starting &&
			h.div
				.class('splash-gradient absolute z-[9997] h-screen w-screen')
				.attr('data-tauri-drag-region', ''),
		starting && h.div.class('splash-cube absolute top-1/2 left-1/2 z-[9996] bg-bg'),
		h.div.class('absolute inset-0 z-[9995] bg-bg'),
	)
}
