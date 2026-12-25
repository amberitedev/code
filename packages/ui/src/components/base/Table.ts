import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { VirtualList } from 'effect/ui/kit'

import { TransitionGroup } from '../../transition.ts'
import { Tooltip } from '../floating/Tooltip.ts'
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
	/**
	 * A plain length or percentage, such as `10rem` or `20%`. WebKit treats calc(), clamp(), min()
	 * and max() as `auto` on table columns.
	 */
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
 * Data table with optional sorting, row selection (including Shift-click ranges), expandable
 * `rowBelow` slots, row transitions, and virtual scrolling. Interactive controls inside a clickable
 * row need their own `.on('click', ...)` handler, which stops delegation to the row.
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
		rowTransitionName,
		tableMinWidth,
		tableLayout = 'fixed',
		rowBelowVisible,
		noShadow = false,
		noFrame = false,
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
		readonly rowTransitionName?: string | undefined
		readonly tableMinWidth?: string | undefined
		readonly tableLayout?: TableLayout | undefined
		/** For a table inside a dialog, which already stands out from the page. */
		readonly noShadow?: boolean | undefined
		/** For a table inside a card that already has the border and corners. */
		readonly noFrame?: boolean | undefined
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

	// The row at `absIndex` in `data`, and the row below it when `rowBelow` shows one.
	const renderRow = (row: T, absIndex: number) => {
		const rowIdKey = getRowRenderKey(row, absIndex)
		const clickable = isRowClickable(row, absIndex)
		const selected = selectedIdSet.has(getSelectionId(row))

		const rowCheckbox = Checkbox(h, {
			key: `${rowIdKey}-select`,
			value: selected,
			class: 'shrink-0 p-4 -outline-offset-[14px] outline-solid rounded-2xl',
			onClick:
				onSelect &&
				(({ shift }) => {
					const next = toggleTableRowSelection(
						selectableRowIds,
						selectedIds,
						selectionAnchorId,
						getSelectionId(row),
						!selected,
						shift,
					)
					return onSelect(next.selectedIds, next.anchorId)
				}),
		})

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
			return [mainTr, false] as const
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

		return [mainTr, belowTr] as const
	}

	const renderDataRows = () => data.flatMap((row, index) => renderRow(row, index))

	const headerCheckbox = Checkbox(h, {
		key: 'select-all',
		value: allSelected,
		indeterminate: someSelected,
		class: 'shrink-0 p-4 focus-visible:!outline-hidden',
		onInput: onSelect && (() => onSelect(allSelected ? [] : [...selectableRowIds], undefined)),
	})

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
			: h.tbody.children(data.length === 0 ? renderEmptyRow() : renderDataRows())

	const tableElement = h.table
		.class(
			'w-full border-separate border-spacing-0 border-surface-4',
			tableLayout === 'auto' ? 'table-auto' : 'table-fixed',
		)
		.style(tableMinWidth ? { minWidth: tableMinWidth } : {})

	const frameClass = [
		'card-surface overflow-hidden bg-transparent',
		noShadow && 'shadow-none',
		noFrame && '!rounded-none !border-0',
	]
	const frame = (table: typeof tableElement, body: View.Content<M, R>) =>
		h.div.class(...frameClass).children(
			header !== undefined &&
				h.div
					.class('border-solid border-0 border-b border-surface-4 bg-surface-3 p-4')
					.children(header),
			h.div.class('overflow-x-auto overflow-y-hidden').children(
				table.children(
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
								// An automatic layout sizes columns by their content, so an unsorted header keeps
								// the arrow's room and sorting moves nothing.
								const reservesSortIcon =
									tableLayout === 'auto' && column.enableSorting === true && !isSorted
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
															isSorted && 'text-contrast',
															(isSorted || reservesSortIcon) && '-mr-1',
														)
														.children(
															Tooltip(h, {
																key: `label:${column.key}`,
																text: column.label,
																truncated: true,
																trigger: h.a
																	.class(
																		'no-click-animation min-w-0 truncate text-inherit no-underline',
																	)
																	.children(column.label ?? ''),
															}),
															column.enableSorting &&
																isSorted &&
																(sortDirection === 'asc'
																	? ChevronUpIcon(h).class('size-4 shrink-0')
																	: ChevronDownIcon(h).class('size-4 shrink-0')),
															reservesSortIcon &&
																ChevronDownIcon(h)
																	.class('invisible size-4 shrink-0')
																	.attr('aria-hidden', 'true'),
														),
									)
								return column.enableSorting && onSort
									? thBase.on('click', onSort(column.key, nextDir))
									: thBase
							}),
						),
					),
					body,
				),
			),
		)

	// Only the rows near the visible part of the nearest scrolling ancestor render, and rows below
	// rows aren't drawn at all.
	return virtualized && data.length > 0
		? VirtualList(h, {
				props: {
					count: data.length,
					itemSize: virtualRowHeight,
					overscan: virtualBufferSize,
					keys: data.map(getRowRenderKey),
					scrollContainer: 'nearest',
					// The header row counts as the first row.
					firstPosition: 2,
					setSize: data.length + 1,
				},
				view: (list) =>
					frame(
						list.table(tableElement),
						list
							.list(h.tbody)
							.children(
								list.items.map((index) =>
									list.item({ element: renderRow(data[index]!, index)[0], index }),
								),
							),
					),
			})
		: frame(tableElement, tbody)
}
