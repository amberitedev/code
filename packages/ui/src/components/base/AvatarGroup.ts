import './AvatarGroup.css'

import * as Effect from 'effect/Effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'
import { Avatar } from './Avatar.ts'

export interface AvatarGroupItem {
	readonly key: string
	readonly name: string
	readonly src: string | null
	/** Faded into `--avatar-group-bg`, for something that is gone. */
	readonly muted?: boolean
	/** Given a soft blue glow, for something that changed. */
	readonly highlighted?: boolean
}

const TILE = '.avatar-group-tile'
const OVERLAP = 14
/** How far the pointer's pull reaches, in pixels. */
const REACH = 90
/** Room kept for the count of the rest. */
const COUNT_WIDTH = 44

/**
 * Shows as many avatars as fit the group's width, with the count of the rest. Around the pointer
 * the fan straightens, spreads and lifts, so the group reacts anywhere over it, not just over an
 * avatar. Works on the DOM as the old component did: the pull changes with every pointer move.
 */
export const AvatarGroupFan = Mount.make('AvatarGroupFan', {}, (root: HTMLElement) =>
	Effect.suspend(() => {
		const tiles = () => Array.from(root.querySelectorAll<HTMLElement>(TILE))
		const count = root.querySelector<HTMLElement>('[data-avatar-group-rest]')
		const fit = () => {
			const all = tiles()
			const first = all[0]
			if (first === undefined) return
			for (const tile of all) tile.hidden = false
			const tileWidth = first.offsetWidth
			const step = tileWidth - OVERLAP
			const fits = (room: number) => Math.max(1, Math.floor((room - tileWidth) / step) + 1)
			const width = root.clientWidth
			const shown = fits(width) >= all.length ? all.length : fits(width - COUNT_WIDTH)
			all.forEach((tile, index) => {
				tile.hidden = index >= shown
			})
			if (count !== null) {
				count.hidden = shown >= all.length
				count.textContent = `+${all.length - shown}`
			}
		}
		let centers: Array<number> = []
		let frame = 0
		const pull = (values: ReadonlyArray<number>) =>
			tiles().forEach((tile, index) => {
				const value = values[index] ?? 0
				tile.style.setProperty('--f', String(value))
				tile.style.zIndex = String(Math.round(value * 10))
			})
		const enter = () => {
			centers = tiles()
				.filter((tile) => !tile.hidden)
				.map((tile) => {
					const rect = tile.getBoundingClientRect()
					return rect.left + rect.width / 2
				})
		}
		const move = (event: PointerEvent) => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(() =>
				pull(
					centers.map((center) => Math.exp(-((event.clientX - center) ** 2) / (2 * REACH ** 2))),
				),
			)
		}
		const leave = () => {
			cancelAnimationFrame(frame)
			pull([])
		}
		const resize = new ResizeObserver(fit)
		resize.observe(root)
		root.addEventListener('pointerenter', enter)
		root.addEventListener('pointermove', move)
		root.addEventListener('pointerleave', leave)
		fit()
		return Effect.never.pipe(
			Effect.as(Component.noop),
			Effect.ensuring(
				Effect.sync(() => {
					cancelAnimationFrame(frame)
					resize.disconnect()
					root.removeEventListener('pointerenter', enter)
					root.removeEventListener('pointermove', move)
					root.removeEventListener('pointerleave', leave)
				}),
			),
		)
	}),
)

/**
 * Avatars fanned out like a hand of cards, the first `max` of them, then the count of the rest.
 * `--avatar-group-bg` should match the background behind the group.
 */
export const AvatarGroup = <M>(
	h: Html.H<M>,
	{
		items,
		size = 40,
		max = 8,
	}: {
		readonly items: ReadonlyArray<AvatarGroupItem>
		readonly size?: number
		readonly max?: number
	},
) => {
	const rest = Math.max(0, items.length - max)
	return h.div
		.attr('data-avatar-group', '')
		.class('flex min-w-0 items-center')
		.style({ '--size': `${size}px` })
		.onMount(AvatarGroupFan())
		.children(
			items.map((item, index) =>
				Tooltip(h, {
					key: `tile-${item.key}`,
					text: item.name,
					// An `a` with no `href` is plain content that still carries a hover tooltip. Out of
					// the global link press styles, whose `transition` would make the fan jump.
					trigger: h.a
						.attr('hidden', index >= max ? '' : undefined)
						.class(
							'avatar-group-tile no-click-animation',
							index % 2 === 1 && 'tilt-right',
							index > 0 && 'overlap',
							item.muted === true && 'muted',
							item.highlighted === true && 'highlighted',
						)
						.children(
							Avatar(h, {
								key: `avatar-${item.key}`,
								props: {
									src: item.src,
									tintBy: item.name,
									alt: item.name,
									size: `${size}px`,
									padTransparentCorners: true,
									noShadow: true,
								},
							}),
						),
				}),
			),
			h.span
				.attr('data-avatar-group-rest', '')
				.attr('hidden', rest > 0 ? undefined : '')
				.class('ml-3 shrink-0 text-sm font-semibold tabular-nums text-secondary')
				.children(`+${rest}`),
		)
}
