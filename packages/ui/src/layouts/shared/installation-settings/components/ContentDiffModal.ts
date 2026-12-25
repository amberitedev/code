import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import FileCogIcon from '@modrinth/assets/icons/file-cog.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import ShieldCheckIcon from '@modrinth/assets/icons/shield-check.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Admonition } from '../../../../components/base/Admonition.ts'
import { Button } from '../../../../components/base/buttons/Button.ts'
import { NewModal } from '../../../../components/modal/NewModal.ts'
import { UnknownFileSandboxNotice } from '../../../../components/modal/UnknownFileSandboxNotice.ts'
import { defineMessages, type VIntl } from '../../../../composables/i18n.ts'
import type { Icon } from '../../../../icons/Icon.ts'
import { commonMessages } from '../../../../utils/common-messages.ts'
import type { ContentDiffItem } from '../types.ts'
import { showsExternalWarning } from '../utils.ts'
import { ContentDiffList } from './ContentDiffList.ts'

const messages = defineMessages({
	removedCount: { id: 'content.diff-modal.removed-count', defaultMessage: '{count} removed' },
	removedDisabledCount: {
		id: 'content.diff-modal.removed-disabled-count',
		defaultMessage: '{count} removed (disabled)',
	},
	addedCount: { id: 'content.diff-modal.added-count', defaultMessage: '{count} added' },
	updatedCount: { id: 'content.diff-modal.updated-count', defaultMessage: '{count} updated' },
	configFileCount: {
		id: 'content.diff-modal.config-file-count',
		defaultMessage: '{count, plural, one {# config file} other {# config files}}',
	},
	unknownFilesWarning: {
		id: 'content.diff-modal.unknown-files-warning',
		defaultMessage: 'Unknown files warning',
	},
	reviewedFiles: {
		id: 'content.diff-modal.reviewed-files',
		defaultMessage: "Files that aren't published to Modrinth aren't reviewed.",
	},
	installAnyway: { id: 'content.diff-modal.install-anyway', defaultMessage: 'Install anyway' },
	sandboxAndInstall: {
		id: 'content.diff-modal.sandbox-and-install',
		defaultMessage: 'Sandbox and install',
	},
	dontInstall: { id: 'content.diff-modal.dont-install', defaultMessage: "Don't install" },
})

/**
 * Asks before a change to an instance's content, listing what it changes. When it adds files
 * Modrinth doesn't know, it warns about those instead, and offers the sandbox with `offerSandbox`.
 * The caller owns `open` and closes it on each answer.
 */
export const ContentDiffModal = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		open,
		header,
		admonitionHeader,
		description,
		diffs,
		confirmLabel,
		confirmIcon,
		addedLabel,
		removedLabel,
		showExternalWarnings = false,
		externalWarningDescription,
		versionDate,
		offerSandbox = false,
		onConfirm,
		onSandbox,
		onCancel,
	}: {
		readonly intl: VIntl
		readonly open: boolean
		readonly header: string
		readonly admonitionHeader?: string | undefined
		readonly description: View.Content<M, R> | string
		readonly diffs: ReadonlyArray<ContentDiffItem>
		readonly confirmLabel: string
		readonly confirmIcon: Icon
		readonly addedLabel?: string
		readonly removedLabel?: string
		readonly showExternalWarnings?: boolean
		readonly externalWarningDescription: string
		/** When the new version came out, shown above the counts. */
		readonly versionDate?: string | undefined
		readonly offerSandbox?: boolean
		readonly onConfirm: M
		readonly onSandbox: M
		readonly onCancel: M
	},
) => {
	const t = intl.formatMessage
	const count = (matches: (diff: ContentDiffItem) => boolean) => diffs.filter(matches).length
	const updated = count((diff) => diff.type === 'updated')
	const added = count((diff) => diff.type === 'added')
	const removed = count((diff) => diff.type === 'removed' && diff.disabled !== true)
	const removedDisabled = count((diff) => diff.type === 'removed' && diff.disabled === true)
	const configFiles = diffs.reduce(
		(total, diff) => (diff.type === 'config_files_updated' ? total + (diff.fileCount ?? 0) : total),
		0,
	)
	const unknownFiles = diffs.some((diff) => showsExternalWarning(diff, showExternalWarnings))
	const counted = (icon: Icon, text: string) =>
		h.div.class('flex items-center gap-1').children(icon(h).class('size-4'), text)

	const body = h.div.children(
		h.div.class('flex flex-col gap-4', unknownFiles ? 'px-6 py-4' : 'p-4').children(
			unknownFiles && h.p.class('m-0 text-primary').children(description),
			unknownFiles
				? Admonition(h, {
						type: 'warning',
						header: t(messages.unknownFilesWarning),
						body: externalWarningDescription,
					}).class('shadow-none')
				: Admonition<M, R>(h, {
						type: 'info',
						header: admonitionHeader,
						children: [description],
					}).class('shadow-none'),
			diffs.length > 0 &&
				h.div
					.class('flex flex-col gap-1')
					.children(
						versionDate !== undefined &&
							h.span.class('font-semibold text-contrast').children(versionDate),
						h.div
							.class('flex flex-wrap items-center gap-2 text-primary')
							.children(
								updated > 0 && counted(RefreshCwIcon, t(messages.updatedCount, { count: updated })),
								added > 0 && counted(PlusIcon, t(messages.addedCount, { count: added })),
								removed > 0 && counted(MinusIcon, t(messages.removedCount, { count: removed })),
								removedDisabled > 0 &&
									counted(MinusIcon, t(messages.removedDisabledCount, { count: removedDisabled })),
								configFiles > 0 &&
									counted(FileCogIcon, t(messages.configFileCount, { count: configFiles })),
							),
					),
		),
		ContentDiffList(h, { props: { diffs, addedLabel, removedLabel, showExternalWarnings } }),
	)

	const actions = unknownFiles
		? h.div.class('flex flex-col gap-6 p-2').children(
				offerSandbox
					? UnknownFileSandboxNotice(h, { intl })
					: h.p.class('m-0 text-primary').children(t(messages.reviewedFiles)),
				h.div.class('flex justify-end gap-2').children(
					Button(h, { type: 'quiet', color: offerSandbox ? undefined : 'orange' })
						.on('click', onConfirm)
						.children(t(messages.installAnyway)),
					offerSandbox
						? Button(h, { type: 'colored', color: 'brand' })
								.on('click', onSandbox)
								.children(
									ShieldCheckIcon(h).attr('aria-hidden', 'true'),
									t(messages.sandboxAndInstall),
								)
						: Button(h, { type: 'colored', color: 'brand' })
								.on('click', onCancel)
								.children(BanIcon(h).attr('aria-hidden', 'true'), t(messages.dontInstall)),
				),
			)
		: h.div
				.class('flex justify-end gap-2 pt-4')
				.children(
					Button(h, { type: 'outlined' })
						.class('!border')
						.on('click', onCancel)
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'brand' })
						.on('click', onConfirm)
						.children(confirmIcon(h).attr('aria-hidden', 'true'), confirmLabel),
				)

	return NewModal(h, {
		props: {
			open,
			header,
			maxWidth: '544px',
			width: '544px',
			noPadding: true,
			scrollable: true,
			hasActions: true,
		},
		onEmit: { Hide: () => onCancel, AfterHide: () => undefined },
		slots: { body, actions },
	})
}
