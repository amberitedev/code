import './splash.css'

import { Button } from '@amberite/ui/components/base/buttons/Button'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import type { Startup, StartupFailure } from '@amberite/contracts/desktop'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

import AppLogo from './app-logo.svg?view'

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
	debugInformation: {
		id: 'app.splash.debug-information',
		defaultMessage: 'Debug information',
	},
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
			'Amberite is unable to migrate to the new directory you selected. Please contact support for help or cancel the directory change.',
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
	const paragraph = (text: string) => h.p.class('m-0').children(text)
	const heading = (text: string) =>
		h.h3.class('m-0 text-base font-semibold text-contrast').children(text)
	switch (reason._tag) {
		case 'DirectoryMoveNoSpace':
			return [heading(t(messages.moveNoSpaceTitle)), paragraph(t(messages.moveNoSpace))]
		case 'DirectoryMovePermissionDenied':
			return [
				heading(t(messages.movePermissionDeniedTitle)),
				paragraph(t(messages.movePermissionDenied)),
			]
		case 'DirectoryMoveFailed':
			return [paragraph(t(messages.moveFailed))]
		case 'Unknown':
			return [
				paragraph(t(messages.startFailedText)),
				paragraph(t(messages.mayFix)),
				h.ul
					.class('m-0 pl-6')
					.children(
						h.li.children(t(messages.fixConnection)),
						h.li.children(t(messages.fixRedownload)),
					),
				h.div.class('h-px w-full bg-surface-5'),
				h.span
					.class('flex items-center gap-2 font-extrabold text-contrast')
					.children(WrenchIcon(h).class('size-4'), t(messages.debugInformation)),
				h.div
					.class(
						'card-surface max-h-40 overflow-auto border-0 bg-surface-2 p-3 font-mono text-sm break-words shadow-none',
					)
					.children(reason.detail),
			]
	}
}

/**
 * What the window shows until the App has started: the wordmark over the cube, with a bar while it
 * starts, or why it failed and a way to try again. The failure is not a dialog as in Modrinth's App,
 * since one would make the window's own controls inert. A failed move of the data folder can also be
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
							.class(
								'flex w-full max-w-140 flex-col gap-3 rounded-2xl bg-surface-3 p-6 text-primary',
							)
							.attr('role', 'alert')
							.children(
								h.h2
									.class('m-0 text-2xl font-semibold text-contrast')
									.children(
										intl.formatMessage(
											startup.reason._tag === 'Unknown' ? messages.startFailed : messages.moveTitle,
										),
									),
								...describe(h, intl, startup.reason),
								h.div
									.class('flex gap-2')
									.children(
										startup.reason._tag === 'Unknown'
											? Button(h, { type: 'colored', color: 'brand' })
													.on('click', onRetry)
													.children(UpdatedIcon(h), intl.formatMessage(commonMessages.retryButton))
											: Button(h)
													.on('click', onRetry)
													.children(UpdatedIcon(h), intl.formatMessage(messages.retryMove)),
										startup.reason._tag !== 'Unknown' &&
											Button(h, { type: 'colored', color: 'red' })
												.on('click', onCancelMove)
												.children(XIcon(h), intl.formatMessage(messages.cancelMove)),
									),
							),
			),
		h.div
			.class('splash-gradient absolute z-[9997] h-screen w-screen')
			.attr('data-tauri-drag-region', ''),
		h.div.class('splash-cube absolute top-1/2 left-1/2 z-[9996] bg-bg'),
		h.div.class('absolute inset-0 z-[9995] bg-bg'),
	)
