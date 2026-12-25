import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import type { Html } from 'effect/ui/html'

import { ActiveDownloads } from '../downloads/ActiveDownloads.ts'
import { DownloadManager } from '../downloads/DownloadManager.ts'
import { InstanceTray } from '../playing/components/InstanceTray.ts'
import type { AppRoute } from '../routes.ts'
import { UpdateButton } from './app-update.ts'
import { Breadcrumbs } from './Breadcrumbs.ts'
import { OfflineIndicator } from './OfflineIndicator.ts'
import { WINDOW_CONTROLS_WIDTH } from './window-controls.ts'

const messages = defineMessages({
	goBack: { id: 'app.navigation.go-back', defaultMessage: 'Go back' },
	goForward: { id: 'app.navigation.go-forward', defaultMessage: 'Go forward' },
	toggleSidebar: { id: 'app.navigation.toggle-sidebar', defaultMessage: 'Toggle sidebar' },
})

const historyButton = 'h-7! w-7! min-w-7! border! border-surface-4! p-0! opacity-100!'

/** The bar across the window's top: the wordmark, back and forward, and the page's breadcrumbs. */
export const TitleBar = <M>(
	h: Html.H<M>,
	{
		intl,
		route,
		windowControls,
		canGoBack,
		canGoForward,
		onBack,
		onForward,
		sidebarToggle,
	}: {
		readonly intl: VIntl
		readonly route: typeof AppRoute.Type
		/** The App draws its own window controls at the right. */
		readonly windowControls: boolean
		readonly canGoBack: boolean
		readonly canGoForward: boolean
		readonly onBack: M
		readonly onForward: M
		/** With "Hide right sidebar" on, a button shows or hides it. */
		readonly sidebarToggle: { readonly open: boolean; readonly onToggle: M } | null
	},
) =>
	h.header
		.class(
			'app-title-bar relative z-[2] flex h-(--top-bar-height) bg-bg-chrome pl-1 [grid-area:status] [.mac-traffic-lights_&]:pl-20',
		)
		.style({ paddingRight: windowControls ? WINDOW_CONTROLS_WIDTH : '0px' })
		.attr('data-tauri-drag-region', '')
		.children(
			h.div
				.class('flex min-w-0 flex-1 items-center overflow-hidden p-2')
				.attr('data-tauri-drag-region', '')
				.children(
					h.span
						.class(
							'pointer-events-none shrink-0 px-1 text-2xl font-extrabold leading-7 tracking-tight text-contrast',
						)
						.children('amberite'),
					h.div
						.class('ml-2 flex shrink-0 items-center gap-2')
						.attr('data-tauri-drag-region', '')
						.children(
							IconButton(h, {
								label: intl.formatMessage(messages.goBack),
								type: 'outlined',
								disabled: !canGoBack,
							})
								.class(historyButton)
								.on('click', onBack)
								.children(
									ChevronLeftIcon(h).class('size-4! text-primary!', !canGoBack && 'opacity-20'),
								),
							IconButton(h, {
								label: intl.formatMessage(messages.goForward),
								type: 'outlined',
								disabled: !canGoForward,
							})
								.class(historyButton)
								.on('click', onForward)
								.children(
									ChevronRightIcon(h).class('size-4! text-primary!', !canGoForward && 'opacity-20'),
								),
						),
					Breadcrumbs(h, { props: { route } }),
				),
			h.section
				.class('ml-auto flex shrink-0 items-center gap-2 pr-3')
				.attr('data-tauri-drag-region', '')
				.children(
					sidebarToggle !== null &&
						IconButton(h, {
							label: intl.formatMessage(messages.toggleSidebar),
							type: sidebarToggle.open ? 'base' : 'quiet',
						})
							.class('mr-1 transition-transform', !sidebarToggle.open && 'rotate-180')
							.attr('aria-pressed', sidebarToggle.open ? 'true' : 'false')
							.on('click', sidebarToggle.onToggle)
							.children(RightArrowIcon(h)),
					DownloadManager(h, { key: 'downloads' }),
					ActiveDownloads(h, { key: 'active' }),
					OfflineIndicator(h, { key: 'offline' }),
					UpdateButton(h, { key: 'update' }),
					InstanceTray(h, { key: 'tray' }),
				),
		)
