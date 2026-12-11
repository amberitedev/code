import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import {
	type ScrollViewport,
	ScrollViewportMount,
	virtualRange,
} from '../../composables/virtual-scroll.ts'
import { TransitionGroup } from '../../transition.ts'
import { Checkbox } from './Checkbox.ts'

export type TableColumnAlign = 'left' | 'center' | 'right'
export type SortDirection = 'asc' | 'desc'
export type TableLayout = 'fixed' | 'auto'

export interface TableColumn<K extends string = string> {
	readonly key: K
	readonly label?: string | undefined
	readonly align?: TableColumnAlign | undefined
	readonly enableSorting?: boolean | undefined
	readonly defaultSortDirection?: SortDirection | undefined
	readonly width?: string | undefined
	readonly headerClass?: string | undefined
	readonly cellClass?: string | undefined
}

export interface TableCellContext<K extends string, T extends Record<string, unknown>> {
	readonly row: T
	readonly value: unknown
	readonly column: TableColumn<K>
	readonly index: number
}

export interface TableRowContext<T extends Record<string, unknown>> {
	readonly row: T
	readonly index: number
}

const ALIGN_CLASSES: Record<TableColumnAlign, string> = {
	left: 'text-left',
	center: 'text-center',
	right: 'text-right',
}

const oppositeSortDirection = (direction: SortDirection): SortDirection =>
	direction === 'asc' ? 'desc' : 'asc'

/** Computes the next selection list and anchor id when toggling one row, including Shift-click ranges. */
export function toggleTableRowSelection(
	selectableRowIds: ReadonlyArray<unknown>,
	selectedIds: ReadonlyArray<unknown>,
	anchorId: unknown,
	id: unknown,
	selectRow: boolean,
	shiftKey: boolean,
): { readonly selectedIds: ReadonlyArray<unknown>; readonly anchorId: unknown } {
	const rowIndex = selectableRowIds.indexOf(id)
	const anchorIndex = selectableRowIds.indexOf(anchorId)

	if (shiftKey && rowIndex !== -1 && anchorIndex !== -1) {
		const startIndex = Math.min(rowIndex, anchorIndex)
		const endIndex = Math.max(rowIndex, anchorIndex)
		const rangeIds = selectableRowIds.slice(startIndex, endIndex + 1)

		if (selectRow) {
			const nextSelectedIds = [...selectedIds]
			const nextSelectedIdSet = new Set(nextSelectedIds)
			for (const rangeId of rangeIds) {
				if (!nextSelectedIdSet.has(rangeId)) {
					nextSelectedIds.push(rangeId)
					nextSelectedIdSet.add(rangeId)
				}
			}
			return { selectedIds: nextSelectedIds, anchorId: id }
		}

		const rangeIdSet = new Set(rangeIds)
		return {
			selectedIds: selectedIds.filter((selectedId) => !rangeIdSet.has(selectedId)),
			anchorId: id,
		}
	}

	return {
		selectedIds: selectRow
			? [...selectedIds, id]
			: selectedIds.filter((selectedId) => selectedId !== id),
		anchorId: id,
	}
}

/**
 * Data table with optional sorting, row selection (including Shift-click range selection),
 * expandable `rowBelow` slots, row transitions, and virtual scrolling.
 *
 * Interactive controls inside a clickable row get their own `.on('click', ...)` handler (which
 * stops delegation to the row in Effect UI); non-interactive `data-no-row-click` wrappers should
 * attach a no-op click handler if the row is clickable.
 */
export const Table = <
	M,
	K extends string = string,
	T extends Record<string, unknown> = Record<K, unknown>,
	R = never,
>(
	h: Html.H<M>,
	{
		columns,
		data,
		showSelection = false,
		rowKey = 'id' as keyof T,
		selectionKey,
		selectionData,
		selectionIds,
		selectedIds = [],
		selectionAnchorId,
		onSelect,
		sortColumn,
		sortDirection = 'asc',
		onSort,
		virtualized = false,
		virtualRowHeight = 56,
		virtualBufferSize = 5,
		viewport = null,
		onViewportChange,
		rowTransitionName,
		tableMinWidth,
		tableLayout = 'fixed',
		rowBelowVisible,
		rowClass,
		rowClickable,
		onRowClick,
		header,
		emptyState,
		headerCells,
		cells,
		rowBelow,
	}: {
		readonly columns: ReadonlyArray<TableColumn<K>>
		readonly data: ReadonlyArray<T>
		readonly showSelection?: boolean | undefined
		readonly rowKey?: keyof T | undefined
		readonly selectionKey?: keyof T | undefined
		readonly selectionData?: ReadonlyArray<T> | undefined
		readonly selectionIds?: ReadonlyArray<unknown> | undefined
		readonly selectedIds?: ReadonlyArray<unknown> | undefined
		readonly selectionAnchorId?: unknown
		readonly onSelect?: ((selectedIds: ReadonlyArray<unknown>, anchorId: unknown) => M) | undefined
		readonly sortColumn?: string | undefined
		readonly sortDirection?: SortDirection | undefined
		readonly onSort?: ((column: string, direction: SortDirection) => M) | undefined
		readonly virtualized?: boolean | undefined
		readonly virtualRowHeight?: number | undefined
		readonly virtualBufferSize?: number | undefined
		readonly viewport?: ScrollViewport | null | undefined
		readonly onViewportChange?: ((viewport: ScrollViewport) => M) | undefined
		readonly rowTransitionName?: string | undefined
		readonly tableMinWidth?: string | undefined
		readonly tableLayout?: TableLayout | undefined
		readonly rowBelowVisible?: boolean | ((row: T, index: number) => boolean) | undefined
		readonly rowClass?: string | ((row: T, index: number) => string) | undefined
		readonly rowClickable?: boolean | ((row: T, index: number) => boolean) | undefined
		readonly onRowClick?: ((row: T, index: number) => M) | undefined
		readonly header?: View.Children<M, R>
		readonly emptyState?: View.Children<M, R>
		readonly headerCells?: Partial<Record<K, (column: TableColumn<K>) => View.Children<M, R>>>
		readonly cells?: Partial<Record<K, (ctx: TableCellContext<K, T>) => View.Children<M, R>>>
		readonly rowBelow?: ((ctx: TableRowContext<T>) => View.Children<M, R>) | undefined
	},
) => {
	const columnSpan = Math.max(columns.length + (showSelection ? 1 : 0), 1)
	const getRowId = (row: T): unknown => row[rowKey]
	const getSelectionId = (row: T): unknown => row[selectionKey ?? rowKey]

	const range = virtualRange(data.length, viewport, {
		itemHeight: virtualRowHeight,
		bufferSize: virtualBufferSize,
		enabled: virtualized,
	})
	const renderedRows = virtualized ? data.slice(range.start, range.end) : data
	const topSpacerHeight = virtualized ? range.top : 0
	const bottomSpacerHeight = virtualized
		? Math.max(0, range.totalHeight - topSpacerHeight - renderedRows.length * virtualRowHeight)
		: 0

	const selectableRows = selectionData ?? data
	const selectableRowIds = selectionIds ?? selectableRows.map(getSelectionId)
	const selectedIdSet = new Set(selectedIds)
	let selectedSelectableIdCount = 0
	for (const id of selectableRowIds) {
		if (selectedIdSet.has(id)) selectedSelectableIdCount++
	}
	const allSelected =
		selectableRowIds.length > 0 && selectedSelectableIdCount === selectableRowIds.length
	const someSelected =
		selectedSelectableIdCount > 0 && selectedSelectableIdCount < selectableRowIds.length

	const getRowRenderKey = (row: T, rowIndex: number): string => {
		const rowId = getRowId(row)
		if (typeof rowId === 'string' || typeof rowId === 'number') return String(rowId)
		return String(rowIndex)
	}

	const isRowClickable = (row: T, index: number): boolean =>
		typeof rowClickable === 'function' ? rowClickable(row, index) : rowClickable === true

	const isRowBelowShown = (row: T, index: number): boolean => {
		if (!rowBelow || virtualized) return false
		if (typeof rowBelowVisible === 'function') return rowBelowVisible(row, index)
		return rowBelowVisible ?? true
	}

	const getRowClasses = (row: T, index: number): ReadonlyArray<string | false | undefined> => {
		const baseClass = index % 2 === 0 ? 'bg-surface-2' : 'bg-surface-1.5'
		const customClass = typeof rowClass === 'function' ? rowClass(row, index) : rowClass
		return customClass ? [baseClass, customClass] : [baseClass]
	}

	const getRowBelowClasses = (row: T, index: number): ReadonlyArray<string | false> => [
		index % 2 === 0 ? 'bg-surface-2' : 'bg-surface-1.5',
		'table-row-below',
		'transition-[filter]',
		isRowClickable(row, index) && 'cursor-pointer',
	]

	const renderEmptyRow = () =>
		h.tr
			.key('empty')
			.class('bg-surface-2')
			.children(
				h.td
					.attr('colspan', String(columnSpan))
					.class('border-solid border-0 border-t border-surface-4 p-0')
					.children(
						emptyState !== undefined
							? emptyState
							: h.div
									.class('text-secondary flex h-64 items-center justify-center')
									.children(' No data available. '),
					),
			)

	const renderDataRows = () =>
		renderedRows.flatMap((row, rowIndex) => {
			const absIndex = virtualized ? range.start + rowIndex : rowIndex
			const rowIdKey = getRowRenderKey(row, absIndex)
			const clickable = isRowClickable(row, absIndex)
			const selected = selectedIdSet.has(getSelectionId(row))

			const checkboxBase = Checkbox(h, { value: selected }).class(
				'shrink-0 p-4 -outline-offset-[14px] outline rounded-2xl',
			)
			const rowCheckbox = onSelect
				? checkboxBase.on('click', ({ shift }) => {
						const next = toggleTableRowSelection(
							selectableRowIds,
							selectedIds,
							selectionAnchorId,
							getSelectionId(row),
							!selected,
							shift,
						)
						return onSelect(next.selectedIds, next.anchorId)
					})
				: checkboxBase

			const mainTrBase = h.tr
				.key(`${rowIdKey}-row`)
				.class(...getRowClasses(row, absIndex))
				.children(
					showSelection &&
						h.td
							.class('w-12 border-solid border-0 border-t border-surface-4 focus:outline-hidden')
							.children(rowCheckbox),
					...columns.map((column) => {
						const customCell = cells?.[column.key]
						const raw = row[column.key]
						return h.td
							.key(column.key)
							.class(
								'text-secondary h-14 overflow-hidden first:pl-4 last:pr-4 border-solid border-0 border-t border-surface-4',
								ALIGN_CLASSES[column.align ?? 'left'],
								column.cellClass,
							)
							.children(
								customCell
									? customCell({ row, value: raw, column, index: absIndex })
									: raw == null
										? ''
										: String(raw),
							)
					}),
				)
			const mainTr =
				clickable && onRowClick ? mainTrBase.on('click', onRowClick(row, absIndex)) : mainTrBase

			if (!isRowBelowShown(row, absIndex) || !rowBelow) {
				return [mainTr]
			}

			const belowTrBase = h.tr
				.key(`${rowIdKey}-below`)
				.class(...getRowBelowClasses(row, absIndex))
				.children(
					h.td
						.attr('colspan', String(columnSpan))
						.class('p-0')
						.children(rowBelow({ row, index: absIndex })),
				)
			const belowTr =
				clickable && onRowClick ? belowTrBase.on('click', onRowClick(row, absIndex)) : belowTrBase

			return [mainTr, belowTr]
		})

	const headerCheckboxBase = Checkbox(h, {
		value: allSelected,
		indeterminate: someSelected,
	}).class('shrink-0 p-4 focus-visible:!outline-hidden')
	const headerCheckbox = onSelect
		? headerCheckboxBase.on('click', () =>
				onSelect(allSelected ? [] : [...selectableRowIds], undefined),
			)
		: headerCheckboxBase

	const tbody =
		rowTransitionName && !virtualized
			? TransitionGroup(h, {
					props: { name: rowTransitionName },
					view: (group) =>
						h.tbody.children(
							data.length === 0
								? group.el(renderEmptyRow())
								: renderDataRows().map((tr) => group.el(tr)),
						),
				})
			: (() => {
					const body = h.tbody.children(
						data.length === 0
							? renderEmptyRow()
							: [
									virtualized &&
										topSpacerHeight > 0 &&
										h.tr
											.key('virtual-top-spacer')
											.attr('aria-hidden', 'true')
											.children(
												h.td
													.attr('colspan', String(columnSpan))
													.class('border-0 p-0')
													.style({ height: `${topSpacerHeight}px` }),
											),
									...renderDataRows(),
									virtualized &&
										bottomSpacerHeight > 0 &&
										h.tr
											.key('virtual-bottom-spacer')
											.attr('aria-hidden', 'true')
											.children(
												h.td
													.attr('colspan', String(columnSpan))
													.class('border-0 p-0')
													.style({ height: `${bottomSpacerHeight}px` }),
											),
								],
					)
					return virtualized && onViewportChange
						? body.onMount(
								ScrollViewportMount({ syncKey: data.length }).pipe(Mount.map(onViewportChange)),
							)
						: body
				})()

	return h.div.class('overflow-hidden rounded-2xl border border-solid border-surface-4').children(
		header !== undefined &&
			h.div
				.class('border-solid border-0 border-b border-surface-4 bg-surface-3 p-4')
				.children(header),
		h.div.class('overflow-x-auto overflow-y-hidden').children(
			h.table
				.class(
					'w-full border-separate border-spacing-0 border-surface-4',
					tableLayout === 'auto' ? 'table-auto' : 'table-fixed',
				)
				.style(tableMinWidth ? { minWidth: tableMinWidth } : {})
				.children(
					h.colgroup.children(
						showSelection && h.col.class('w-12'),
						...columns.map((column) =>
							h.col.key(column.key).style(column.width ? { width: column.width } : {}),
						),
					),
					h.thead.children(
						h.tr.class('bg-surface-3').children(
							showSelection && h.th.class('w-12').children(headerCheckbox),
							...columns.map((column) => {
								const customHeader = headerCells?.[column.key]
								const isSorted = sortColumn === column.key
								const defaultDir = column.defaultSortDirection ?? 'asc'
								const nextDir =
									isSorted && sortDirection === defaultDir
										? oppositeSortDirection(defaultDir)
										: defaultDir
								const thBase = h.th
									.key(column.key)
									.class(
										'h-12 pr-2 first:pl-4 last:pr-4',
										ALIGN_CLASSES[column.align ?? 'left'],
										column.enableSorting && 'cursor-pointer select-none',
										column.headerClass,
									)
									.style(column.width ? { width: column.width } : {})
									.children(
										customHeader
											? customHeader(column)
											: (column.label || column.enableSorting) &&
													h.span
														.class(
															'inline-flex min-w-0 max-w-full items-center gap-1 font-semibold',
															isSorted && 'text-contrast -mr-1',
														)
														.children(
															h.span.class('min-w-0 truncate').children(column.label ?? ''),
															column.enableSorting &&
																isSorted &&
																(sortDirection === 'asc'
																	? ChevronUpIcon(h).class('size-4 shrink-0')
																	: ChevronDownIcon(h).class('size-4 shrink-0')),
														),
									)
								return column.enableSorting && onSort
									? thBase.on('click', onSort(column.key, nextDir))
									: thBase
							}),
						),
					),
					tbody,
				),
		),
	)
}
