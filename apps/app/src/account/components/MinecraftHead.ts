import { Avatar } from '@amberite/ui/components/base/Avatar'
import type { Html } from 'effect/ui/html'

/** A head render of a Minecraft account's skin. */
export const minecraftHead = (id: string) => `https://mc-heads.net/avatar/${id}/128`

/**
 * A Minecraft account as every list and card shows it: its head, its name, and `label` under that.
 * With no `id` it is a place for an account, with Steve's head.
 */
export const minecraftAccount = <M>(
	h: Html.H<M>,
	{
		id,
		name,
		label,
	}: { readonly id: string | undefined; readonly name: string; readonly label: string },
) =>
	[
		Avatar(h, {
			key: `head-${id}`,
			props: {
				src:
					id === undefined
						? 'https://launcher-files.modrinth.com/assets/steve_head.png'
						: minecraftHead(id),
				size: '36px',
			},
		}),
		h.span
			.key(`name-${id}`)
			.class('flex min-w-0 flex-1 flex-col text-left leading-tight')
			.children(
				h.span.class('truncate font-semibold text-contrast').children(name),
				h.span.class('truncate text-sm font-normal text-secondary').children(label),
			),
	] as const
