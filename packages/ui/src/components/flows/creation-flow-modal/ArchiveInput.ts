import FileIcon from '@modrinth/assets/icons/file.svg?view'
import FolderUpIcon from '@modrinth/assets/icons/folder-up.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { defineMessages, type VIntl } from '../../../composables/i18n.ts'
import { IconButton } from '../../base/buttons/IconButton.ts'

const messages = defineMessages({
	uploadPrompt: {
		id: 'creation-flow.curseforge.upload-prompt',
		defaultMessage: 'Drag and drop file or click to browse',
	},
	removeFile: {
		id: 'creation-flow.curseforge.remove-file',
		defaultMessage: 'Remove {filename}',
	},
})

/** One archive, dropped or picked. Shows `filename` in place of the drop zone once there is one. */
export const ArchiveInput = <M>(
	h: Html.H<M>,
	{
		intl,
		filename,
		accept,
		disabled = false,
		onChange,
	}: {
		readonly intl: VIntl
		readonly filename: string | null
		/** Extensions, as `.mrpack`. */
		readonly accept: ReadonlyArray<string>
		readonly disabled?: boolean
		readonly onChange: (file: File | null) => M
	},
) =>
	filename !== null
		? h.div
				.key('file')
				.class(
					'flex h-10 min-w-0 items-center gap-2 rounded-lg border border-solid border-surface-5 bg-surface-4 px-4',
				)
				.children(
					FileIcon(h).class('size-5 shrink-0 text-primary').attr('aria-hidden', 'true'),
					h.span
						.class('min-w-0 flex-1 truncate font-semibold text-contrast')
						.attr('title', filename)
						.children(filename),
					IconButton(h, {
						type: 'quiet',
						size: 'sm',
						disabled,
						label: intl.formatMessage(messages.removeFile, { filename }),
					})
						.on('click', onChange(null))
						.children(XIcon(h).attr('aria-hidden', 'true')),
				)
		: FileDrop(h, {
				key: 'drop',
				props: { accept, disabled },
				onEmit: {
					Picked: ({ files }) => onChange(files[0] ?? null),
					Rejected: () => undefined,
				},
				view: (drop) =>
					drop.root(h.div).children(
						drop
							.trigger(h.button)
							.class(
								'flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed p-5 text-contrast transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand',
								drop.dragOver ? 'border-brand bg-brand-highlight' : 'border-surface-4 bg-surface-2',
							)
							.children(
								h.span
									.class(
										'grid size-10 place-content-center rounded-lg border border-solid border-brand bg-brand-highlight text-brand',
									)
									.children(FolderUpIcon(h).class('size-6 text-brand').attr('aria-hidden', 'true')),
								h.span
									.class(
										'text-center text-sm text-pretty',
										drop.dragOver ? 'text-brand' : 'text-primary',
									)
									.children(intl.formatMessage(messages.uploadPrompt)),
							),
					),
			})
