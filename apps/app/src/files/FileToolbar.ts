import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import ShareIcon from '@modrinth/assets/icons/share.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Effect from 'effect/Effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import './FileToolbar.css'

const messages = defineMessages({
	fileNavigation: { id: 'files.navbar.file-navigation', defaultMessage: 'File navigation' },
	breadcrumbNavigation: {
		id: 'files.navbar.breadcrumb-navigation',
		defaultMessage: 'Breadcrumb navigation',
	},
	backToHome: { id: 'files.navbar.back-to-home', defaultMessage: 'Back to home' },
	searchFiles: { id: 'files.navbar.search-files', defaultMessage: 'Search files' },
	uploadFiles: { id: 'button.upload-files', defaultMessage: 'Upload files' },
	moreCreateOptions: {
		id: 'files.navbar.more-create-options',
		defaultMessage: 'More ways to add files',
	},
	newFile: { id: 'files.navbar.new-file', defaultMessage: 'New file' },
	newFolder: { id: 'files.navbar.new-folder', defaultMessage: 'New folder' },
	refreshing: { id: 'label.refreshing', defaultMessage: 'Refreshing...' },
	shareToMclogs: { id: 'files.navbar.share-to-mclogs', defaultMessage: 'Share to mclo.gs' },
	findInFile: { id: 'files.navbar.find-in-file', defaultMessage: 'Find in file' },
})

/**
 * Breadcrumbs too long for the bar fade at the edges, and drift to the end and back while the
 * pointer is over them. After the pointer leaves, the drift finishes its round first. The state
 * sits in data attributes (`data-overflowing`, `data-scrolling`) that FileToolbar.css reads.
 */
export const BreadcrumbMarquee = Mount.make('BreadcrumbMarquee', {}, (outer: HTMLElement) =>
	Effect.suspend(() => {
		const inner = outer.firstElementChild
		if (!(inner instanceof HTMLElement)) return Effect.never.pipe(Effect.as(Component.noop))
		let hovered = false
		let stopping = false
		const measure = () => {
			const overflow = inner.scrollWidth - outer.clientWidth
			if (overflow > 0) {
				outer.dataset.overflowing = ''
				outer.style.setProperty('--scroll-distance', `-${overflow + 12}px`)
			} else {
				delete outer.dataset.overflowing
				delete outer.dataset.scrolling
				stopping = false
				outer.style.removeProperty('--scroll-distance')
			}
		}
		const enter = () => {
			hovered = true
			stopping = false
			if ('overflowing' in outer.dataset) outer.dataset.scrolling = ''
		}
		const leave = () => {
			hovered = false
			if ('scrolling' in outer.dataset) stopping = true
		}
		const iteration = () => {
			if (stopping && !hovered) {
				delete outer.dataset.scrolling
				stopping = false
			}
		}
		const resize = new ResizeObserver(measure)
		resize.observe(outer)
		resize.observe(inner)
		// A folder opened or left changes the width after the next frame.
		const children = new MutationObserver(() => requestAnimationFrame(measure))
		children.observe(inner, { childList: true })
		outer.addEventListener('mouseenter', enter)
		outer.addEventListener('mouseleave', leave)
		inner.addEventListener('animationiteration', iteration)
		measure()
		return Effect.never.pipe(
			Effect.as(Component.noop),
			Effect.ensuring(
				Effect.sync(() => {
					resize.disconnect()
					children.disconnect()
					outer.removeEventListener('mouseenter', enter)
					outer.removeEventListener('mouseleave', leave)
					inner.removeEventListener('animationiteration', iteration)
				}),
			),
		)
	}),
)

/** What a file or folder can be made as. */
type NewItem = 'file' | 'directory'

/**
 * The rows above the files: the way down to the open folder or file, the button that adds files,
 * then search and refresh, which fold away while a file is open.
 */
export const FileToolbar = <M>(
	h: Html.H<M>,
	{
		intl,
		root,
		path,
		editing,
		search,
		refresh,
		add,
		file,
		onOpen,
	}: {
		readonly intl: VIntl
		/** The name of the folder everything is in, when there is one to show. */
		readonly root: string | null
		readonly path: string
		/** The name of the open file. */
		readonly editing: string | undefined
		readonly search: { readonly value: string; readonly onInput: (search: string) => M }
		/** Left out where the files cannot be read again by hand. */
		readonly refresh: { readonly running: boolean; readonly onClick: M } | undefined
		readonly add: {
			/** Why nothing can be added to this folder. */
			readonly refused: string | undefined
			readonly menuOpen: boolean
			readonly onMenu: (open: boolean) => M
			readonly onUpload: (files: ReadonlyArray<File>) => M
			readonly onCreate: (kind: NewItem) => M
		}
		/** What the open text file can do. */
		readonly file:
			| {
					readonly finding: boolean
					readonly onFind: M
					/** Left out for a file that is not a log. */
					readonly onShare: M | undefined
			  }
			| undefined
		readonly onOpen: (path: string) => M
	},
) => {
	const t = intl.formatMessage
	const segments = path === '' ? [] : path.split('/')
	const crumbs = [
		...(root === null ? [] : [{ name: root, path: '' }]),
		...segments.map((name, index) => ({ name, path: segments.slice(0, index + 1).join('/') })),
	]
	const crumb = (at: { readonly name: string; readonly path: string }, index: number) => {
		const last = index === crumbs.length - 1
		const here = last && editing === undefined
		return h.li
			.key(`${index}:${at.name}`)
			.class('breadcrumb relative flex shrink-0 items-center text-sm')
			.children(
				Button(h, { type: 'quiet' })
					.class('whitespace-nowrap', here && '!text-contrast')
					.attr('aria-current', here ? 'location' : undefined)
					.on('click', onOpen(at.path))
					.children(at.name),
				!here &&
					ChevronRightIcon(h).class('size-4 shrink-0 text-secondary').attr('aria-hidden', 'true'),
			)
	}
	const look = { type: 'colored', color: 'brand', size: 'lg' } as const
	const disabled = add.refused !== undefined
	const refreshLabel = t(
		refresh?.running === true ? messages.refreshing : commonMessages.refreshButton,
	)
	return h.header
		.attr('aria-label', t(messages.fileNavigation))
		.class('flex select-none flex-col')
		.children(
			h.div.class('flex min-h-[42px] items-center justify-between gap-2').children(
				h.nav
					.attr('aria-label', t(messages.breadcrumbNavigation))
					.class('m-0 flex min-w-0 shrink items-center p-0 text-contrast')
					.children(
						h.div.class('mr-2 shrink-0').children(
							Tooltip(h, {
								key: 'home',
								text: t(messages.backToHome),
								trigger: IconButton(h, { label: t(messages.backToHome) })
									.class('bg-surface-4')
									.on('click', onOpen(''))
									.children(HomeIcon(h).attr('aria-hidden', 'true')),
							}),
						),
						h.div
							.class('breadcrumbs flex min-w-0 shrink items-center overflow-hidden')
							.onMount(BreadcrumbMarquee())
							.children(
								h.ol
									.class('relative m-0 flex w-fit list-none items-center p-0')
									.children(
										crumbs.map(crumb),
										editing !== undefined &&
											h.li
												.key('editing')
												.class('flex shrink-0 items-center whitespace-nowrap px-3 text-base')
												.children(
													h.span
														.attr('aria-current', 'location')
														.class('font-semibold text-contrast')
														.children(editing),
												),
									),
							),
					),
				file !== undefined &&
					h.div.class('flex gap-2').children(
						file.onShare !== undefined &&
							Tooltip(h, {
								key: 'share',
								text: t(messages.shareToMclogs),
								trigger: IconButton(h, { type: 'quiet', label: t(messages.shareToMclogs) })
									.on('click', file.onShare)
									.children(ShareIcon(h).attr('aria-hidden', 'true')),
							}),
						Tooltip(h, {
							key: 'find',
							text: t(messages.findInFile),
							trigger: IconButton(h, {
								label: t(messages.findInFile),
								...(file.finding ? { type: 'colored', color: 'brand' } : { type: 'quiet' }),
							})
								.attr('aria-pressed', file.finding ? 'true' : 'false')
								.on('click', file.onFind)
								.children(SearchIcon(h).attr('aria-hidden', 'true')),
						}),
					),
				editing === undefined &&
					FileDrop(h, {
						key: 'upload',
						props: { multiple: true, disabled },
						onEmit: {
							Picked: ({ files }) => add.onUpload(files),
							Rejected: () => undefined,
						},
						view: (drop) =>
							drop.root(h.div.class('ml-auto shrink-0')).children(
								Tooltip(h, {
									key: 'refused',
									text: add.refused,
									trigger: h.a
										.attr('tabindex', disabled ? '0' : undefined)
										.class('flex shrink-0')
										.children(
											SplitButton(h, {
												key: 'add',
												...look,
												disabled,
												primary: drop
													.trigger(Button(h, { ...look, disabled }))
													.children(
														UploadIcon(h).attr('aria-hidden', 'true'),
														t(messages.uploadFiles),
													),
												menuLabel: t(messages.moreCreateOptions),
												open: add.menuOpen,
												onOpenChange: add.onMenu,
												options: [
													{
														id: 'file',
														label: t(messages.newFile),
														icon: BoxIcon,
														onPick: add.onCreate('file'),
													},
													{
														id: 'directory',
														label: t(messages.newFolder),
														icon: FolderOpenIcon,
														onPick: add.onCreate('directory'),
													},
												],
											}),
										),
								}),
							),
					}),
			),
			Collapsible(h, {
				key: 'search',
				props: {
					collapsed: editing !== undefined,
					durationMs: 200,
					overflowVisible: true,
					fade: true,
				},
				slots: {
					body: ListToolbar(h, {
						key: 'toolbar',
						intl,
						class: 'pt-4',
						search: { ...search, placeholder: t(messages.searchFiles) },
						actions: refresh && [
							Tooltip(h, {
								key: 'refresh',
								text: refreshLabel,
								trigger: IconButton(h, {
									label: refreshLabel,
									type: 'outlined',
									size: 'lg',
									disabled: refresh.running,
								})
									.on('click', refresh.onClick)
									.children(
										RefreshCwIcon(h)
											.attr('aria-hidden', 'true')
											.class(refresh.running && 'animate-spin'),
									),
							}),
						],
					}),
				},
			}),
		)
}
