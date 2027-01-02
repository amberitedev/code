import './TaskCard.css'

import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ProgressBar } from '@amberite/ui/components/base/ProgressBar'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import TextSearchIcon from '@modrinth/assets/icons/text-search.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import type { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import type { Section } from './announce.ts'

const messages = defineMessages({
	failed: { id: 'app.download-manager.failed', defaultMessage: 'Failed' },
	eta: {
		id: 'app.download-manager.eta',
		defaultMessage: 'Estimated time remaining for this download',
	},
	retry: { id: 'app.action-bar.install.retry', defaultMessage: 'Retry' },
	inspectDetails: {
		id: 'app.action-bar.install.inspect-details',
		defaultMessage: 'Inspect details',
	},
	copied: { id: 'app.action-bar.install.copied-details', defaultMessage: 'Copied' },
	open: { id: 'app.download-manager.open', defaultMessage: 'Open' },
	openInstance: {
		id: 'app.download-manager.open-instance-label',
		defaultMessage: 'Open instance: {title}',
	},
	openInFolder: {
		id: 'app.download-manager.open-in-folder-label',
		defaultMessage: 'Open in folder: {title}',
	},
})

/** An install, an export or a push as the Tasks panel shows it. */
export interface Task<M> {
	readonly id: string
	readonly section: typeof Section.Type
	readonly title: string
	readonly text: string
	/** What is named under the title while it runs. */
	readonly kind: string | null
	readonly icon: { readonly instanceId: string; readonly path: string } | null
	readonly placeholder: Icon
	/** How far the phase it is in is, from 0 to 1. */
	readonly progress: number
	/** How far the whole task is. */
	readonly overall: number
	readonly progressLabel: string
	readonly rate: number | null
	readonly eta: string
	readonly startedAt: number
	readonly finishedAt: number | null
	/** It is being undone. */
	readonly canceling: boolean
	/** It waits for its turn. */
	readonly queued: boolean
	/** Its instance's page, once that is installed. */
	readonly href: string | null
	readonly busy: boolean
	/** Cancels, dismisses or removes it. */
	readonly leave: {
		readonly label: string
		readonly message: M
		readonly disabled: boolean
	} | null
	readonly retry: M | null
	readonly reveal: M | null
	readonly details: M | null
	readonly copied: boolean
}

/** A line of text that shows whole on hover when it is cut off. */
const Line = <M>(h: Html.H<M>, key: string, text: string, className: string) =>
	Tooltip(h, {
		key: `${key}:${text}`,
		text,
		truncated: true,
		trigger: h.a.class('no-click-animation block min-w-0 truncate', className).children(text),
	})

const TaskIcon = <M>(
	h: Html.H<M>,
	{ id, title, icon, placeholder }: Task<M>,
	look: { readonly size: string; readonly corners: string; readonly placeholder: string },
) =>
	icon === null
		? h.div
				.key('icon')
				.class(
					'flex shrink-0 items-center justify-center bg-button-bg text-secondary',
					look.corners,
				)
				.style({ width: look.size, height: look.size })
				.children(placeholder(h).class(look.placeholder).attr('aria-hidden', 'true'))
		: InstanceIcon(h, {
				key: `icon:${id}`,
				props: {
					instanceId: icon.instanceId,
					name: title,
					iconPath: icon.path,
					size: look.size,
					noShadow: true,
					class: look.corners,
				},
			})

/** A task that runs or failed: a card of its own, and only one that moves has a bar. */
export const TaskCard = <M>(h: Html.H<M>, intl: VIntl, task: Task<M>) => {
	const { id, title, text, leave, retry, details, busy, canceling } = task
	const t = intl.formatMessage
	const failed = task.section === 'attention'
	const still = canceling || task.queued
	const subtitle = still ? text : task.kind
	return h.div
		.key(id)
		.attr('aria-busy', busy ? 'true' : undefined)
		.class('card-shadow flex flex-col gap-3 rounded-xl bg-surface-4 p-3')
		.children(
			h.div.class('flex items-center gap-2', canceling && 'opacity-50').children(
				TaskIcon(h, task, { size: '36px', corners: 'rounded-xl!', placeholder: 'size-5' }),
				h.div
					.class('flex min-w-0 flex-1 flex-col gap-0.5')
					.children(
						Line(h, `title:${id}`, title, 'text-sm font-semibold leading-5 text-contrast'),
						failed
							? h.span
									.class('flex min-w-0 items-center gap-1.5 text-xs leading-4 text-secondary')
									.children(
										h.span
											.class('size-1.5 shrink-0 rounded-full bg-red')
											.attr('aria-hidden', 'true'),
										h.span
											.class('shrink-0 font-semibold text-contrast')
											.children(t(messages.failed)),
										Line(h, `text:${id}`, text, 'text-inherit'),
									)
							: subtitle !== null &&
									h.span.class('truncate text-xs leading-4 text-secondary').children(subtitle),
					),
				leave !== null &&
					Tooltip(h, {
						key: `leave:${id}`,
						text: leave.label,
						trigger: IconButton(h, {
							label: leave.label,
							type: failed ? 'quiet' : 'base',
							size: 'xs',
							disabled: busy || leave.disabled,
						})
							.on('click', leave.message)
							.children(XIcon(h)),
					}),
			),
			task.section === 'active' &&
				!still &&
				h.div.class('flex flex-col gap-2').children(
					h.div.class('task-progress').children(
						ProgressBar(h, {
							key: `progress:${id}`,
							progress: task.progress,
							gradientBorder: false,
							label: `${title}: ${text}`,
							fullWidth: true,
						}),
					),
					h.div
						.class(
							'flex items-center justify-between gap-2 text-xs font-medium leading-4 text-primary tabular-nums',
						)
						.children(
							h.span.class('truncate').children(text),
							h.span.class('flex shrink-0 items-center gap-1').children(
								task.progressLabel !== '' && h.span.children(task.progressLabel),
								task.progressLabel !== '' && task.eta !== '' && h.span.children('·'),
								task.eta !== '' &&
									HoverTip(h, {
										key: `eta:${id}`,
										text: t(messages.eta),
										labelled: false,
										trigger: h.span.children(task.eta),
									}),
							),
						),
				),
			(retry !== null || details !== null) &&
				h.div.class('-mt-1 flex flex-wrap items-center gap-1.5 pl-11').children(
					retry !== null &&
						Button(h, { size: 'xs', disabled: busy })
							.on('click', retry)
							.children(UpdatedIcon(h), t(messages.retry)),
					details !== null &&
						Button(h, { type: 'quiet', size: 'xs', disabled: busy })
							.on('click', details)
							.children(
								task.copied ? CheckIcon(h) : TextSearchIcon(h),
								t(task.copied ? messages.copied : messages.inspectDetails),
							),
				),
		)
}

/** A task that is done: a row of the Recent card. `onOpen` is sent as its instance's page opens. */
export const RecentTask = <M>(h: Html.H<M>, intl: VIntl, task: Task<M>, onOpen: M) => {
	const { id, title, text, href, reveal, leave, details, finishedAt, busy } = task
	const t = intl.formatMessage
	const detailsLabel = t(task.copied ? messages.copied : messages.inspectDetails)
	return h.div
		.key(id)
		.attr('aria-busy', busy ? 'true' : undefined)
		.class('flex items-center gap-2.5 py-1.5 pl-2')
		.children(
			TaskIcon(h, task, { size: '28px', corners: 'rounded-lg!', placeholder: 'size-4' }),
			h.div
				.class('flex min-w-0 flex-1 flex-col')
				.children(
					Line(h, `title:${id}`, title, 'text-sm font-semibold leading-5 text-contrast'),
					h.span
						.class('truncate text-xs leading-4 text-secondary')
						.children(
							text,
							finishedAt !== null && ' · ',
							finishedAt !== null &&
								h.time
									.attr('datetime', DateTime.formatIso(DateTime.makeUnsafe(finishedAt)))
									.children(
										useRelativeTime(intl, { style: 'narrow', numeric: 'always' })(finishedAt),
									),
						),
				),
			href !== null &&
				Tooltip(h, {
					key: `open:${id}`,
					text: t(messages.openInstance, { title }),
					trigger: ButtonLink(h, { href, size: 'xs' })
						.attr('aria-label', t(messages.openInstance, { title }))
						.on('click', onOpen)
						.children(t(messages.open)),
				}),
			reveal !== null &&
				Tooltip(h, {
					key: `reveal:${id}`,
					text: t(messages.openInFolder, { title }),
					trigger: Button(h, { size: 'xs' })
						.attr('aria-label', t(messages.openInFolder, { title }))
						.on('click', reveal)
						.children(t(commonMessages.openFolderButton)),
				}),
			details !== null &&
				Tooltip(h, {
					key: `details:${id}`,
					text: detailsLabel,
					trigger: IconButton(h, {
						label: detailsLabel,
						type: 'quiet',
						size: 'xs',
						disabled: busy,
					})
						.on('click', details)
						.children(task.copied ? CheckIcon(h) : TextSearchIcon(h)),
				}),
			leave !== null &&
				Tooltip(h, {
					key: `leave:${id}`,
					text: leave.label,
					trigger: IconButton(h, {
						label: leave.label,
						type: 'quiet',
						size: 'xs',
						disabled: busy || leave.disabled,
					})
						.on('click', leave.message)
						.children(XIcon(h)),
				}),
		)
}
