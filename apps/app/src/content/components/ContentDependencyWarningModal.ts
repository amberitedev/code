import { Admonition } from '@amberite/ui/components/base/Admonition'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { CompactVersion, ContentSummary, type SummarizedContent } from './ContentSummary.ts'

const messages = defineMessages({
	header: { id: 'content.dependency-warning.header', defaultMessage: 'Dependency warning' },
	admonitionHeader: {
		id: 'content.dependency-warning.admonition-header',
		defaultMessage: 'This content is required by other content',
	},
	singleAdmonitionBody: {
		id: 'content.dependency-warning.single-admonition-body',
		defaultMessage:
			'{project} is installed as a dependency. Deleting it may break your {context} or stop dependent content from loading correctly.',
	},
	bulkAdmonitionBody: {
		id: 'content.dependency-warning.bulk-admonition-body',
		defaultMessage:
			'Some selected projects are installed as dependencies. Deleting them may break your {context} or stop dependent content from loading correctly.',
	},
	deletingLabel: { id: 'content.dependency-warning.deleting-label', defaultMessage: 'Deleting' },
	affectedDependentsLabel: {
		id: 'content.dependency-warning.affected-dependents-label',
		defaultMessage: 'Affected {count, plural, one {project} other {projects}}',
	},
	whatHappensLabel: {
		id: 'content.dependency-warning.what-happens-label',
		defaultMessage: 'What happens?',
	},
	effectDependentContent: {
		id: 'content.dependency-warning.effect-dependent-content',
		defaultMessage: 'Dependent content may fail to load or may disable itself',
	},
	effectInstance: {
		id: 'content.dependency-warning.effect-instance',
		defaultMessage: 'Your {context} may crash, refuse to start, or behave unexpectedly',
	},
	deleteAnywayButton: {
		id: 'content.dependency-warning.delete-anyway-button',
		defaultMessage: 'Delete anyway',
	},
	deleteManyAnywayButton: {
		id: 'content.dependency-warning.delete-many-anyway-button',
		defaultMessage: 'Delete {count, number} {itemType} anyway',
	},
	disableDependentsLabel: {
		id: 'content.dependency-warning.disable-dependents-label',
		defaultMessage: 'Disable dependents after deleting',
	},
	instanceContext: {
		id: 'content.dependency-warning.context.instance',
		defaultMessage: 'instance',
	},
})

/** A file in the popup, by the key its summary is drawn under. */
export interface ListedContent {
	readonly key: string
	readonly content: SummarizedContent
}

const card = 'rounded-xl border border-solid border-surface-5 p-4 !bg-surface-2'

/**
 * Asks before deleting content that other content of an instance needs. `deleting` are the needed
 * files, `dependents` the files that need them with the titles of what they need. `itemType` names
 * the deleted files' kind for the button.
 */
export const ContentDependencyWarningModal = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		open,
		deleting,
		dependents,
		itemType,
		disableDependents,
		backup,
		disabled,
		onDisableDependents,
		onConfirm,
		onClose,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly open: boolean
		readonly deleting: ReadonlyArray<ListedContent>
		readonly dependents: ReadonlyArray<ListedContent & { readonly needs: ReadonlyArray<string> }>
		readonly itemType: string
		readonly disableDependents: boolean
		/** The offer to back up first. */
		readonly backup: View.Content<M, R>
		readonly disabled: boolean
		readonly onDisableDependents: (value: boolean) => M
		readonly onConfirm: M
		readonly onClose: M
	},
) => {
	const t = intl.formatMessage
	const context = t(messages.instanceContext)
	const [only] = deleting
	const list = <S>(key: string, items: ReadonlyArray<View.Content<M, S>>) =>
		ScrollFade(h, {
			key,
			content: h.div.class('flex flex-col gap-2').children(items),
			maxHeight: '212px',
			size: '0.5rem',
		})
	const summary = (key: string, content: SummarizedContent, badges?: View.Children<M, never>) =>
		ContentSummary(h, {
			key,
			intl,
			content,
			typeIcon: true,
			badges,
			below: content.uploaded
				? undefined
				: [BulletDivider(h).class('shrink-0'), CompactVersion(h, key, content)],
		})
	return NewModal(h, {
		key,
		props: {
			open,
			header: t(messages.header),
			maxWidth: '560px',
			hasActions: true,
			fade: 'danger',
		},
		onEmit: { Hide: () => onClose, AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-6').children(
				Admonition(h, {
					type: 'critical',
					header: t(messages.admonitionHeader),
					body:
						only !== undefined && deleting.length === 1
							? t(messages.singleAdmonitionBody, { project: only.content.title, context })
							: t(messages.bulkAdmonitionBody, { context }),
				}).class('shadow-none'),
				deleting.length > 0 &&
					h.div.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(t(messages.deletingLabel)),
						list(
							'deleting',
							deleting.map((item) =>
								h.div
									.key(item.key)
									.class(card)
									.children(summary(`deleting:${item.key}`, item.content)),
							),
						),
					),
				dependents.length > 0 &&
					h.div.class('flex flex-col gap-2').children(
						h.span
							.class('font-semibold text-contrast')
							.children(t(messages.affectedDependentsLabel, { count: dependents.length })),
						list(
							'dependents',
							dependents.map((item) =>
								h.div
									.key(item.key)
									.class(card)
									.children(
										summary(`dependent:${item.key}`, item.content, [
											h.span
												.class('flex min-w-0 flex-wrap items-center gap-1')
												.children(
													item.needs.map((title) =>
														h.span
															.class('mr-0.5 truncate text-xs text-secondary')
															.attr('title', title)
															.children(`(${title})`),
													),
												),
										]),
									),
							),
						),
					),
				h.div.class('flex flex-col gap-4').children(
					h.div.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(t(messages.whatHappensLabel)),
						h.ul
							.class('m-0 list-disc pl-6 text-primary')
							.children(
								h.li
									.class('leading-6 marker:text-secondary')
									.children(t(messages.effectDependentContent)),
								h.li
									.class('leading-6 marker:text-secondary')
									.children(t(messages.effectInstance, { context })),
							),
						Checkbox(h, {
							key: 'disable-dependents',
							value: disableDependents,
							label: t(messages.disableDependentsLabel),
							labelClass: 'font-medium text-primary',
							class: 'mt-1',
							onInput: onDisableDependents,
						}),
					),
					backup,
				),
			),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.class('!border !border-surface-5')
					.on('click', onClose)
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
				Button(h, { type: 'colored', color: 'red', disabled })
					.on('click', onConfirm)
					.children(
						TrashIcon(h).attr('aria-hidden', 'true'),
						deleting.length <= 1
							? t(messages.deleteAnywayButton)
							: t(messages.deleteManyAnywayButton, { count: deleting.length, itemType }),
					),
			),
		},
	})
}
