// The backend's contract spells fields in camelCase; upstream's modules and types spell them in
// snake_case. `snake` converts an answer for code that hands it to upstream's types.

type SnakeKey<K extends string> = K extends `${infer Head}${infer Tail}`
	? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${SnakeKey<Tail>}`
	: K

/** `T` with every key in snake_case, as `snake` returns it. */
export type Snake<T> = T extends Uint8Array
	? T
	: T extends readonly unknown[]
		? { -readonly [K in keyof T]: Snake<T[K]> }
		: T extends object
			? {
					-readonly [
						K in keyof T as K extends string ? (string extends K ? K : SnakeKey<K>) : K
					]: Snake<T[K]>
				}
			: T

/** `userId` as `user_id`. */
export const snakeKey = (key: string) =>
	key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)

function snakeKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(snakeKeys)
	if (
		typeof value !== 'object' ||
		value === null ||
		Object.getPrototypeOf(value) !== Object.prototype
	)
		return value
	return Object.fromEntries(
		Object.entries(value).map(([name, item]) => [snakeKey(name), snakeKeys(item)]),
	)
}

/** A value with snake_case keys at every depth. Keys already in snake_case stay as they are. */
export const snake = <T>(value: T) => snakeKeys(value) as Snake<T>
