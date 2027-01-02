/** What `forgivingSearch` reads of an entry, best match first. */
export interface SearchText {
	readonly title: string
	/** Other names people look for it by. */
	readonly keywords?: ReadonlyArray<string> | undefined
	/** Where it is, such as its page. */
	readonly place?: string | undefined
	readonly description?: string | undefined
}

const wordsOf = (text: string) =>
	text
		.toLowerCase()
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word !== '')

/** The typos between `typed` and the start of `word`; two letters swapped count as one. */
const typosToPrefix = (typed: string, word: string) => {
	let before: ReadonlyArray<number> = []
	let row = Array.from({ length: word.length + 1 }, (_, column) => column)
	for (let i = 1; i <= typed.length; i++) {
		const next = [i]
		for (let j = 1; j <= word.length; j++) {
			const swapped = i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]
			next.push(
				Math.min(
					(row[j] ?? i) + 1,
					(next[j - 1] ?? i) + 1,
					(row[j - 1] ?? i) + (typed[i - 1] === word[j - 1] ? 0 : 1),
					swapped ? (before[j - 2] ?? i) + 1 : Infinity,
				),
			)
		}
		before = row
		row = next
	}
	return Math.min(...row)
}

const allowedTypos = (typed: string) => (typed.length < 4 ? 0 : typed.length < 8 ? 1 : 2)

const startsLike = (typed: string, words: ReadonlyArray<string>) =>
	words.some((word) => word.startsWith(typed))

// Three letters are in too many words, as `ram` is in `frame`. Languages written without spaces
// have no words to start, so any part of their text counts.
const contains = (typed: string, words: ReadonlyArray<string>) =>
	(typed.length >= 4 || /[^a-z0-9]/.test(typed)) && words.some((word) => word.includes(typed))

// A typo in the first letter is rare, and allowing it lets unrelated words in.
const misspells = (typed: string, words: ReadonlyArray<string>) =>
	words.some((word) => word[0] === typed[0] && typosToPrefix(typed, word) <= allowedTypos(typed))

/**
 * The entries that match every word of `query`, best first. A word matches the start of a word,
 * part of one in the title, or a title or keyword it is a typo or two away from. Descriptions
 * take no typos, so a slip never brings in an entry that only mentions something alike.
 */
export const forgivingSearch = <Entry extends SearchText>(
	entries: ReadonlyArray<Entry>,
	query: string,
): ReadonlyArray<Entry> => {
	const typed = wordsOf(query)
	if (typed.length === 0) return []
	return entries
		.flatMap((entry) => {
			const title = wordsOf(entry.title)
			const keywords = (entry.keywords ?? []).flatMap(wordsOf)
			const place = wordsOf(entry.place ?? '')
			const description = wordsOf(entry.description ?? '')
			const scores = typed.map((word) =>
				startsLike(word, title)
					? 6
					: startsLike(word, keywords)
						? 5
						: contains(word, title)
							? 4
							: startsLike(word, place)
								? 3
								: startsLike(word, description)
									? 2
									: misspells(word, title) || misspells(word, keywords)
										? 1
										: 0,
			)
			return scores.includes(0)
				? []
				: [{ entry, score: scores.reduce((sum: number, score) => sum + score, 0) }]
		})
		.toSorted((a, b) => b.score - a.score)
		.map(({ entry }) => entry)
}
