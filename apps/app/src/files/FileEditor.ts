import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import {
	type AceEditorEvent,
	AceEditorMount,
	AceSearchStep,
} from '@amberite/ui/composables/ace-editor'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { Transition } from '@amberite/ui/transition'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { getEditorLanguage, getFileExtension } from '@amberite/ui/utils/file-extensions'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import './FileEditor.css'

const messages = defineMessages({
	findInFile: { id: 'files.editor.find-in-file', defaultMessage: 'Find' },
	matchCount: { id: 'files.editor.find-match-count', defaultMessage: '{current} of {total}' },
	noResults: { id: 'files.editor.find-no-results', defaultMessage: 'No results' },
	previousMatch: { id: 'files.editor.find-previous-match', defaultMessage: 'Previous match' },
	nextMatch: { id: 'files.editor.find-next-match', defaultMessage: 'Next match' },
	toggleReplace: { id: 'files.editor.find-toggle-replace', defaultMessage: 'Toggle replace' },
	replaceInFile: { id: 'files.editor.replace-in-file', defaultMessage: 'Replace' },
	replace: { id: 'files.editor.replace', defaultMessage: 'Replace' },
	replaceAll: { id: 'files.editor.replace-all', defaultMessage: 'Replace All' },
})

/** An open search in the file. */
export const FileSearch = Schema.Struct({
	query: Schema.String,
	replacing: Schema.Boolean,
	replacement: Schema.String,
	/** The match the search is on, from 1. */
	current: Schema.Int,
	step: Schema.NullOr(AceSearchStep),
})
export type FileSearch = typeof FileSearch.Type

/** What can be done in a search. */
export const FileSearchAction = Schema.TaggedUnion({
	Toggle: {},
	OpenReplace: {},
	ToggleReplace: {},
	Type: { query: Schema.String },
	TypeReplacement: { text: Schema.String },
	Step: { kind: AceSearchStep.fields.kind },
})
export type FileSearchAction = typeof FileSearchAction.Type

const opened: FileSearch = {
	query: '',
	replacing: false,
	replacement: '',
	current: 1,
	step: null,
}

/** How often `query` occurs in `text`, whatever its case. */
const countMatches = (text: string, query: string) =>
	query === '' ? 0 : text.toLowerCase().split(query.toLowerCase()).length - 1

/** The search after `action`, null once it is closed. `text` is what the file holds. */
export const searchFile = (
	search: FileSearch | null,
	action: FileSearchAction,
	text: string,
): FileSearch | null => {
	if (action._tag === 'Toggle') return search === null ? opened : null
	if (action._tag === 'OpenReplace') return { ...(search ?? opened), replacing: true }
	if (search === null) return null
	switch (action._tag) {
		case 'ToggleReplace':
			return { ...search, replacing: !search.replacing }
		case 'Type':
			return { ...search, query: action.query, current: 1 }
		case 'TypeReplacement':
			return { ...search, replacement: action.text }
		case 'Step': {
			const total = countMatches(text, search.query)
			if (total === 0) return search
			const at = Math.min(search.current, total)
			const { kind } = action
			return {
				...search,
				current:
					kind === 'next'
						? (at % total) + 1
						: kind === 'previous'
							? ((at - 2 + total) % total) + 1
							: kind === 'replaceAll'
								? 1
								: at,
				step: { id: (search.step?.id ?? 0) + 1, kind, text: search.replacement },
			}
		}
	}
}

/** The search opens with the caret in its field. */
const FocusField = Mount.make('FocusFileSearch', {}, (field: HTMLElement) =>
	Effect.sync(() => {
		field.querySelector('input')?.focus()
		return Component.noop
	}),
)

/** Makes the editor reach down to the end of the page's view, with the page's own gap below it. */
export const FillPage = Mount.make('FillPage', {}, (editor: HTMLElement) =>
	Effect.suspend(() => {
		const fill = () => {
			let page = editor.parentElement
			while (page !== null && !/auto|scroll/.test(getComputedStyle(page).overflowY))
				page = page.parentElement
			const bottom = page?.getBoundingClientRect().bottom ?? window.innerHeight
			editor.style.height = `${Math.max(300, bottom - editor.getBoundingClientRect().top - 24)}px`
		}
		fill()
		window.addEventListener('resize', fill)
		// What is above it folds away over a moment, which moves it.
		const moved = new ResizeObserver(fill)
		if (editor.parentElement !== null) moved.observe(editor.parentElement)
		return Effect.never.pipe(
			Effect.as(Component.noop),
			Effect.ensuring(
				Effect.sync(() => {
					window.removeEventListener('resize', fill)
					moved.disconnect()
				}),
			),
		)
	}),
)

/** The text of a file in a code editor, with its search over the corner. */
export const FileEditor = <M>(
	h: Html.H<M>,
	{
		intl,
		name,
		text,
		readOnly,
		search,
		onEditor,
		onSearch,
	}: {
		readonly intl: VIntl
		readonly name: string
		/** Null until the file is read. */
		readonly text: string | null
		readonly readOnly: boolean
		readonly search: FileSearch | null
		readonly onEditor: (event: AceEditorEvent) => M
		readonly onSearch: (action: FileSearchAction) => M
	},
) =>
	h.div
		.class(
			'relative flex h-[300px] flex-col overflow-hidden rounded-[20px] border border-solid border-surface-4 shadow-sm',
		)
		.onMount(FillPage())
		.children(
			Transition(h, {
				key: 'search',
				props: { name: 'file-search' },
				view: (transition) =>
					transition.el(
						search !== null &&
							text !== null &&
							SearchBar(h, { intl, text, readOnly, search, onSearch }),
					),
			}),
			text === null
				? h.div
						.class('flex h-full items-center justify-center bg-bg-raised')
						.children(SpinnerIcon(h).class('h-8 w-8 text-secondary'))
				: h.div
						.key('editor')
						.attr('role', 'group')
						.attr('aria-label', name)
						.class('ace-modrinth h-full')
						.style({ fontSize: '0.875rem' })
						.onMount(
							AceEditorMount({
								value: text,
								lang: getEditorLanguage(getFileExtension(name)),
								readOnly,
								query: search?.query ?? null,
								step: search?.step ?? null,
							}).pipe(Mount.map(onEditor)),
						),
		)

const SearchBar = <M>(
	h: Html.H<M>,
	{
		intl,
		text,
		readOnly,
		search,
		onSearch,
	}: {
		readonly intl: VIntl
		readonly text: string
		readonly readOnly: boolean
		readonly search: FileSearch
		readonly onSearch: (action: FileSearchAction) => M
	},
) => {
	const t = intl.formatMessage
	const total = countMatches(text, search.query)
	const step = (kind: AceSearchStep['kind']) => onSearch({ _tag: 'Step', kind })
	const icon = (
		label: string,
		glyph: typeof XIcon,
		message: M,
		{ disabled = false, turned = false } = {},
	) =>
		Tooltip(h, {
			key: label,
			text: label,
			trigger: IconButton(h, { type: 'quiet', label, disabled })
				.on('click', message)
				.children(
					glyph(h)
						.attr('aria-hidden', 'true')
						.class('transition-transform duration-150', turned && 'rotate-90'),
				),
		})
	return h.div
		.class(
			'absolute right-3 top-3 z-10 flex flex-col gap-1 rounded-2xl border border-solid border-surface-5 bg-surface-3 p-1.5 shadow-lg',
		)
		.on('keydown', ({ key }) => (key === 'Escape' ? onSearch({ _tag: 'Toggle' }) : undefined))
		.children(
			h.div.class('flex items-center gap-1').children(
				icon(t(messages.toggleReplace), ChevronRightIcon, onSearch({ _tag: 'ToggleReplace' }), {
					disabled: readOnly,
					turned: search.replacing,
				}),
				h.div
					.key('query')
					.onMount(FocusField())
					.children(
						Input(h, {
							key: 'find',
							value: search.query,
							type: 'search',
							size: 'small',
							autocomplete: 'off',
							placeholder: t(messages.findInFile),
							wrapperClass: 'w-44',
							onInput: (query) => onSearch({ _tag: 'Type', query: String(query ?? '') }),
							input: (input) =>
								input.on('keydown', ({ key, shift }) =>
									key === 'Enter' ? step(shift ? 'previous' : 'next') : undefined,
								),
						}),
					),
				h.span
					.class('min-w-[6rem] px-1 text-sm tabular-nums text-secondary')
					.children(
						total > 0
							? t(messages.matchCount, { current: Math.min(search.current, total), total })
							: search.query === ''
								? ''
								: t(messages.noResults),
					),
				icon(t(messages.previousMatch), ChevronUpIcon, step('previous'), { disabled: total === 0 }),
				icon(t(messages.nextMatch), ChevronDownIcon, step('next'), { disabled: total === 0 }),
				h.div.class('mx-0.5 h-4 w-px bg-surface-5'),
				icon(t(commonMessages.closeButton), XIcon, onSearch({ _tag: 'Toggle' })),
			),
			search.replacing &&
				h.div
					.key('replace')
					.class('flex items-center gap-1')
					.children(
						h.div.class('w-9 shrink-0'),
						h.div
							.key('replacement')
							.onMount(FocusField())
							.children(
								Input(h, {
									key: 'replace',
									value: search.replacement,
									type: 'search',
									size: 'small',
									autocomplete: 'off',
									disabled: readOnly,
									placeholder: t(messages.replaceInFile),
									wrapperClass: 'w-44',
									onInput: (text) =>
										onSearch({ _tag: 'TypeReplacement', text: String(text ?? '') }),
									input: (input) =>
										input.on('keydown', ({ key }) =>
											key === 'Enter' && !readOnly ? step('replace') : undefined,
										),
								}),
							),
						...(['replace', 'replaceAll'] as const).map((kind) =>
							Button(h, { type: 'outlined', disabled: readOnly || total === 0 })
								.class('!h-8 whitespace-nowrap px-2 text-sm disabled:opacity-50')
								.on('click', step(kind))
								.children(t(messages[kind])),
						),
					),
		)
}
