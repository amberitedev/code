import type { Backup } from '@amberite/contracts/core'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import CalendarClockIcon from '@modrinth/assets/icons/calendar-clock.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import * as DateTime from 'effect/DateTime'
import type { Html } from 'effect/ui/html'

/** Marks a backup the schedule made. */
export const AutoBadge = <M>(h: Html.H<M>) =>
	h.span
		.class(
			'inline-flex h-7 shrink-0 items-center rounded-full border border-solid border-blue bg-highlight-blue px-2.5 text-sm font-semibold text-blue',
		)
		.children('Auto')

/** The backups a question is about, each with its date, under `label`. */
export const BackupPreviewList = <M>(
	h: Html.H<M>,
	{
		label,
		backups,
		formatDate,
	}: {
		readonly label: string
		readonly backups: ReadonlyArray<Backup>
		readonly formatDate: (date: Date) => string
	},
) =>
	h.div.class('flex min-w-0 flex-col gap-2').children(
		h.span.class('font-semibold text-contrast').children(label),
		ScrollFade(h, {
			key: 'backups',
			maxHeight: '240px',
			size: '0.5rem',
			content: h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
				backups.map((backup) =>
					h.li
						.key(backup.id)
						.class('flex min-w-0 items-center gap-4 rounded-[20px] bg-surface-2 p-4')
						.children(
							h.div
								.class(
									'flex size-10 shrink-0 items-center justify-center rounded-2xl border border-solid border-surface-5 bg-surface-4',
								)
								.children(
									(backup.automated ? CalendarClockIcon : SaveIcon)(h)
										.class('size-6 text-secondary')
										.attr('aria-hidden', 'true'),
								),
							h.div.class('flex min-w-0 flex-col gap-1.5').children(
								h.div.class('flex min-w-0 items-center gap-2').children(
									Tooltip(h, {
										key: `name:${backup.id}`,
										text: backup.name,
										truncated: true,
										trigger: h.a
											.class('min-w-0 truncate font-semibold text-contrast')
											.children(backup.name),
									}),
									backup.automated && AutoBadge(h),
								),
								h.span
									.class('text-sm font-medium text-secondary')
									.children(formatDate(DateTime.toDateUtc(backup.createdAt))),
							),
						),
				),
			),
		}),
	)
