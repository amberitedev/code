import * as Schema from 'effect/Schema'

export const ChangingItems = Schema.Array(Schema.String)
export type ChangingItems = typeof ChangingItems.Type

export const markChanging = (items: ChangingItems, id: string): ChangingItems =>
	items.includes(id) ? items : [...items, id]

export const unmarkChanging = (items: ChangingItems, id: string): ChangingItems =>
	items.includes(id) ? items.filter((item) => item !== id) : items

export const isChanging = (items: ChangingItems, id: string): boolean => items.includes(id)
