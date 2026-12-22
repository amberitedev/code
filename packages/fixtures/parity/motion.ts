// The motion check: what each step animates, and how, in both Apps.

import type { Animated } from './browser.ts'

/** How far a duration, delay or start may drift, in milliseconds: one step of the filming clock. */
const DRIFT = 16
/** How far apart two animations' boxes may sit and still pair, in pixels between their middles. */
const NEAR = 64

const properties = (animation: Animated) =>
	animation.keyframes
		.split('; ')
		.map((part) => part.split(' ')[0])
		.join(', ')

// `translate`, `scale` and `rotate` are parts of `transform`, so either way of writing a move pairs.
const PARTS = /\b(translate|scale|rotate)\b/g
const family = (animation: Animated) => properties(animation).replace(PARTS, 'transform')
// Visibility only flips with a fade; on its own it shows nothing.
const shows = (animation: Animated) => properties(animation) !== 'visibility'

const said = (animation: Animated) =>
	`${properties(animation)} on ${animation.target} at x ${animation.x}, y ${animation.y}`

const timing = (animation: Animated) =>
	`${animation.duration}ms ${animation.easing}` +
	(animation.delay ? ` after ${animation.delay}ms` : '') +
	(animation.iterations === 'forever' ? ', forever' : '')

const middle = (animation: Animated) => [
	animation.x + animation.width / 2,
	animation.y + animation.height / 2,
]
const distance = (a: Animated, b: Animated) => {
	const [ax = 0, ay = 0] = middle(a)
	const [bx = 0, by = 0] = middle(b)
	return Math.hypot(ax - bx, ay - by)
}
// Spaces are the browser's, a scale of none is a scale of 1, and a blur of 0 is no blur.
const values = (animation: Animated) =>
	animation.keyframes
		.split('; ')
		.map((part) => (part.startsWith('scale ') ? part.replace(/\bnone\b/g, '1') : part))
		.join('; ')
		.replace(/\bblur\(0px\)/g, 'none')
		// A transition caught a frame in starts a hair off its first value.
		.replace(/\d+\.\d+/g, (number) => String(Math.round(Number(number) * 100) / 100))
		.replace(/\s+/g, '')

/**
 * Pairs the old App's animations with the new one's by what they animate and where, and says
 * each difference. `transform` and `translate` or `scale` pair on timing alone. Old animations
 * that repeat forever are not owed (the repo bans them); a new one always counts.
 */
export function compareMotion(
	before: ReadonlyArray<Animated>,
	after: ReadonlyArray<Animated>,
): ReadonlyArray<string> {
	const free = new Set(after.filter(shows))
	const lines: Array<string> = []
	const owed = before.filter((animation) => animation.iterations !== 'forever' && shows(animation))
	const candidates = owed
		.flatMap((old) =>
			[...free]
				.filter((now) => family(now) === family(old) && distance(old, now) <= NEAR)
				.map((now) => [old, now] as const),
		)
		.sort(([a, b], [c, d]) => distance(a, b) - distance(c, d))
	const paired = new Set<Animated>()
	for (const [old, now] of candidates) {
		if (paired.has(old) || !free.has(now)) continue
		paired.add(old)
		free.delete(now)
		// A delay in CSS and a wait in JavaScript look the same, so only when the motion begins counts.
		const begins = (animation: Animated) => animation.start + animation.delay
		const changes = [
			Math.abs(old.duration - now.duration) > DRIFT ||
			old.easing !== now.easing ||
			old.iterations !== now.iterations
				? `runs ${timing(now)}, the old App ${timing(old)}`
				: '',
			Math.abs(begins(old) - begins(now)) > DRIFT * 2
				? `begins ${begins(now)}ms after the step, the old App ${begins(old)}ms`
				: '',
			properties(old) === properties(now) && values(old) !== values(now)
				? `goes ${now.keyframes}, the old App ${old.keyframes}`
				: '',
		].filter(Boolean)
		if (changes.length > 0) lines.push(`animates differently: ${said(now)}: ${changes.join('; ')}`)
	}
	for (const old of owed.filter((animation) => !paired.has(animation)))
		lines.unshift(`missing animation: ${said(old)}, ${old.keyframes}, ${timing(old)}`)
	for (const now of free)
		lines.unshift(
			now.iterations === 'forever'
				? `repeats forever, which the repo does not allow: ${said(now)}`
				: `extra animation: ${said(now)}, ${now.keyframes}, ${timing(now)}`,
		)
	return collapse(lines)
}

/** Lines that differ only in the element and its place, such as twenty cards that fade alike, as one. */
function collapse(lines: ReadonlyArray<string>): ReadonlyArray<string> {
	const groups = new Map<string, Array<string>>()
	for (const line of lines) {
		const shape = line.replace(/ on [^:,]*? at x \d+, y \d+/, '')
		groups.set(shape, [...(groups.get(shape) ?? []), line])
	}
	return [...groups.values()].map((group) =>
		group.length === 1 ? group[0]! : `${group[0]!} (and ${group.length - 1} more like it)`,
	)
}
