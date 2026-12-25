import type { ContentItem } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { formatProjectTypeSentence } from '@amberite/ui/utils/common-messages'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import * as DateTime from 'effect/DateTime'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type { Html } from 'effect/ui/html'

import { ContentType } from '../content.ts'

const messages = defineMessages({
	settings: { id: 'content.managed-card.settings', defaultMessage: 'Installation settings' },
	moreActions: { id: 'content.managed-card.more-actions', defaultMessage: 'More actions' },
	viewContent: { id: 'content.managed-card.view-content', defaultMessage: 'View content' },
	providedBy: { id: 'content.managed-card.provided-by', defaultMessage: 'Provided by' },
	updated: { id: 'content.managed-card.updated', defaultMessage: 'Updated {time}' },
	synced: { id: 'content.managed-card.synced', defaultMessage: 'Synced {time}' },
	loading: {
		id: 'content.managed-card.summary.loading',
		defaultMessage: 'Loading managed content summary',
	},
	empty: {
		id: 'content.managed-card.summary.no-provided-content',
		defaultMessage: 'No provided content',
	},
	installing: {
		id: 'content.managed-card.summary.installing',
		defaultMessage: 'Installing content...',
	},
})

type Provided = ReadonlyArray<ContentItem>

/** How many files of each type `items` holds, in Modrinth's order. */
const countsOf = (items: Provided) =>
	ContentType.literals.flatMap((type) => {
		const count = items.filter(
			(item) => (item.project_type === 'shaderpack' ? 'shader' : item.project_type) === type,
		).length
		return count > 0 ? [{ type, count }] : []
	})

const Summary = <M>(
	h: Html.H<M>,
	intl: VIntl,
	content: AsyncResult.AsyncResult<Provided, unknown>,
	installing: boolean,
) => {
	const line = h.span.class('font-medium leading-6 text-secondary')
	if (installing)
		return line.attr('role', 'status').children(intl.formatMessage(messages.installing))
	if (AsyncResult.isInitial(content)) {
		const bar = (width: string) => h.div.class('h-5 rounded bg-surface-4', width)
		return h.div
			.class('flex h-6 items-center gap-2')
			.attr('role', 'status')
			.attr('aria-label', intl.formatMessage(messages.loading))
			.children(
				bar('w-20'),
				BulletDivider(h).class('!mx-0'),
				bar('w-32'),
				BulletDivider(h).class('!mx-0'),
				bar('w-20'),
			)
	}
	const counts = AsyncResult.isSuccess(content) ? countsOf(content.value) : []
	if (counts.length === 0) return line.children(intl.formatMessage(messages.empty))
	return h.div.class('min-w-0 overflow-hidden text-secondary').children(
		h.div.class('-ml-[22px] flex flex-wrap items-center gap-y-2').children(
			counts.map(({ type, count }) =>
				h.div
					.key(type)
					.class('flex items-center whitespace-nowrap')
					.children(
						BulletDivider(h).class('!mx-2'),
						h.div
							.class('flex items-center gap-1.5')
							.children(
								getProjectTypeIcon(type)(h).attr('aria-hidden', 'true').class('size-5 shrink-0'),
								h.span
									.class('font-medium leading-6')
									.children(
										`${count.toLocaleString(intl.locale)} ${formatProjectTypeSentence(intl.formatMessage, type, count)}`,
									),
							),
					),
			),
		),
	)
}

/**
 * The card over content something else provides, such as a modpack: what it brings, who provides
 * it, and what can be done with it.
 */
export const ManagedCard = <M>(
	h: Html.H<M>,
	{
		intl,
		title,
		manager,
		titleIcon = true,
		content,
		status,
		version,
		updatedAt,
		syncedAt,
		installing = false,
		disabled = false,
		onView,
		onSettings,
		menu,
		action,
	}: {
		readonly intl: VIntl
		readonly title: string
		readonly manager: {
			readonly name: string
			readonly iconUrl: string | null
			readonly href?: string | undefined
			/** A word after the name, such as "server". */
			readonly suffix?: string | undefined
			/** Their picture is round. */
			readonly person?: boolean | undefined
		}
		/** Whether the provider's picture also stands beside the title. */
		readonly titleIcon?: boolean | undefined
		/** The files it provides. */
		readonly content: AsyncResult.AsyncResult<Provided, unknown>
		readonly status?: string | undefined
		readonly version?: { readonly number: string; readonly href?: string | undefined } | undefined
		readonly updatedAt?: DateTime.DateTime | undefined
		/** When its source was last asked for an update. */
		readonly syncedAt?: DateTime.DateTime | undefined
		readonly installing?: boolean | undefined
		readonly disabled?: boolean | undefined
		readonly onView: M
		/** Opens the page of its settings that changes what provides the content. */
		readonly onSettings: M
		/** Extra actions behind a "more" button, such as unlinking. */
		readonly menu?:
			| {
					readonly open: boolean
					readonly onOpenChange: (open: boolean) => M
					readonly options: ReadonlyArray<ActionMenuOption<M>>
			  }
			| undefined
		readonly action?:
			| {
					readonly label: string
					readonly icon: Icon
					readonly onClick: M
					readonly running: boolean
					/** Stands out, for an update that waits. */
					readonly color?: 'brand' | undefined
			  }
			| undefined
	},
) => {
	const t = intl.formatMessage
	const linkOr = (href: string | undefined) =>
		href === undefined ? h.span : h.a.attr('href', href).class('hover:underline')
	const icon = (key: string, size: string) => ({
		key,
		props: {
			src: manager.iconUrl,
			alt: manager.name,
			size,
			tintBy: manager.name,
			noShadow: true,
		},
	})
	const divider = () => BulletDivider(h).class('!mx-0')
	const time = updatedAt ?? syncedAt
	const updated = time && DateTime.toEpochMillis(time)
	return h.section
		.class(
			'card-surface @container overflow-hidden rounded-[20px] !bg-transparent shadow-[0_1px_1px_rgba(0,0,0,0.12)]',
		)
		.attr('aria-busy', disabled ? 'true' : undefined)
		.children(
			h.div
				.class(
					'flex min-h-[94px] flex-wrap items-center justify-between gap-4 bg-surface-3 px-[18px] py-4',
				)
				.children(
					h.div
						.class('flex min-w-[min(22rem,100%)] flex-[999_1_0%] items-center gap-4 pl-0.5')
						.children(
							titleIcon &&
								linkOr(manager.href)
									.class('shrink-0')
									.children(Avatar(h, icon('icon', '4rem'))),
							h.div
								.class('flex min-w-0 flex-1 flex-col gap-1.5')
								.children(
									h.h2.class('m-0 text-2xl font-semibold leading-8 text-contrast').children(title),
									Summary(h, intl, content, installing),
								),
						),
					h.div.class('flex grow items-center gap-2').children(
						Button(h, { type: 'base', size: 'lg', disabled })
							.class('grow')
							.on('click', onView)
							.children(EyeIcon(h).attr('aria-hidden', 'true'), t(messages.viewContent)),
						Tooltip(h, {
							key: 'settings',
							text: t(messages.settings),
							trigger: IconButton(h, {
								label: t(messages.settings),
								type: 'outlined',
								size: 'lg',
								disabled,
							})
								.on('click', onSettings)
								.children(WrenchIcon(h)),
						}),
						menu !== undefined &&
							ActionMenu(h, {
								key: 'more',
								label: t(messages.moreActions),
								...menu,
								view: ({ button }) =>
									button(
										IconButton(h, {
											label: t(messages.moreActions),
											type: 'outlined',
											size: 'lg',
											disabled,
										}),
										disabled,
									).children(MoreVerticalIcon(h)),
							}),
					),
				),
			h.div.class('h-px bg-surface-4'),
			h.div
				.class(
					'flex min-h-14 flex-col items-stretch justify-between gap-x-4 gap-y-3 bg-surface-2 px-[18px] py-4 !font-semibold text-secondary @[480px]:flex-row @[480px]:items-center',
				)
				.children(
					h.div
						.class(
							'flex min-w-0 flex-col gap-2 @[700px]:flex-row @[700px]:flex-wrap @[700px]:items-center',
						)
						.children(
							h.div.class('flex min-w-0 items-center gap-1.5').children(
								LockIcon(h).attr('aria-hidden', 'true').class('size-5 shrink-0'),
								h.div.class('flex min-w-0 items-center gap-[5px]').children(
									h.span.class('whitespace-nowrap').children(t(messages.providedBy)),
									linkOr(manager.href)
										.class('flex min-w-0 items-center gap-1.5 text-secondary')
										.children(
											Avatar(h, {
												key: 'provider',
												props: {
													...icon('provider', '1.5rem').props,
													circle: manager.person === true,
													class: manager.person === true ? undefined : '!rounded-[6px]',
												},
											}),
											h.span.class('truncate').attr('title', manager.name).children(manager.name),
										),
									manager.suffix !== undefined &&
										h.span.class('whitespace-nowrap').children(manager.suffix),
								),
							),
							status !== undefined && divider().class('@max-[700px]:hidden'),
							status !== undefined && h.span.children(status),
							(version !== undefined || updated !== undefined) &&
								divider().class('@max-[700px]:hidden'),
							(version !== undefined || updated !== undefined) &&
								h.div.class('flex items-center gap-2').children(
									version !== undefined &&
										linkOr(version.href)
											.class('whitespace-nowrap text-secondary')
											.children(version.number),
									version !== undefined && updated !== undefined && divider(),
									updated !== undefined &&
										HoverTip(h, {
											key: 'updated',
											text: useFormatDateTime(intl, { dateStyle: 'long', timeStyle: 'short' })(
												updated,
											),
											labelled: false,
											trigger: h.div
												.class(
													'flex cursor-help items-center whitespace-nowrap',
													updatedAt === undefined ? 'gap-1.5' : 'gap-2',
												)
												.children(
													ClockIcon(h).attr('aria-hidden', 'true').class('size-5 shrink-0'),
													h.span.children(
														t(updatedAt === undefined ? messages.synced : messages.updated, {
															time: useRelativeTime(intl)(updated),
														}),
													),
												),
										}),
								),
						),
					action !== undefined &&
						Button(h, {
							type: 'quiet',
							...(action.color === undefined ? {} : { color: action.color }),
							disabled: disabled || action.running,
						})
							.class(
								'w-full shadow-[0_0_0_1px_var(--surface-5)] @[480px]:w-auto @[480px]:shadow-none',
							)
							.on('click', action.onClick)
							.children(
								(action.running ? SpinnerIcon : action.icon)(h).attr('aria-hidden', 'true'),
								action.label,
							),
				),
		)
}
