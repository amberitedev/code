import type { Backup } from '@amberite/contracts/core'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import * as DateTime from 'effect/DateTime'
import type { Html } from 'effect/ui/html'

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
						.class('flex items-center gap-3 rounded-2xl bg-surface-2 p-3')
						.children(
							h.div
								.class(
									'flex size-10 shrink-0 items-center justify-center rounded-xl border border-solid border-surface-5 bg-surface-4',
								)
								.children(
									DatabaseBackupIcon(h).class('size-6 text-secondary').attr('aria-hidden', 'true'),
								),
							h.div
								.class('flex min-w-0 flex-col')
								.children(
									h.span.class('truncate font-semibold text-contrast').children(backup.name),
									h.span
										.class('text-sm text-secondary')
										.children(formatDate(DateTime.toDateUtc(backup.createdAt))),
								),
						),
				),
			),
		}),
	)
