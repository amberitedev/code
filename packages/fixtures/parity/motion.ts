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
// Spaces are the browser's, and a scale of none is a scale of 1.
const values = (animation: Animated) =>
	animation.keyframes
		.split('; ')
		.map((part) => (part.startsWith('scale ') ? part.replace(/\bnone\b/g, '1') : part))
		.join('; ')
		.replace(/\s+/g, '')

/**
 * Pairs the old App's animations with the new one's by what they animate and where, and says
 * each difference. An old animation that repeats forever is not owed: the repo holds those still,
 * since they repaint every frame. A new one that repeats forever always counts.
 */
export function compareMotion(
	before: ReadonlyArray<Animated>,
	after: ReadonlyArray<Animated>,
): ReadonlyArray<string> {
	const free = new Set(after)
	const lines: Array<string> = []
	const owed = before.filter((animation) => animation.iterations !== 'forever')
	const candidates = owed
		.flatMap((old) =>
			[...free]
				.filter((now) => properties(now) === properties(old) && distance(old, now) <= NEAR)
				.map((now) => [old, now] as const),
		)
		.sort(([a, b], [c, d]) => distance(a, b) - distance(c, d))
	const paired = new Set<Animated>()
	for (const [old, now] of candidates) {
		if (paired.has(old) || !free.has(now)) continue
		paired.add(old)
		free.delete(now)
		const changes = [
			Math.abs(old.duration - now.duration) > DRIFT ||
			Math.abs(old.delay - now.delay) > DRIFT ||
			old.easing !== now.easing ||
			old.iterations !== now.iterations
				? `runs ${timing(now)}, the old App ${timing(old)}`
				: '',
			Math.abs(old.start - now.start) > DRIFT * 2
				? `starts ${now.start}ms after the step, the old App ${old.start}ms`
				: '',
			values(old) !== values(now) ? `goes ${now.keyframes}, the old App ${old.keyframes}` : '',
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
