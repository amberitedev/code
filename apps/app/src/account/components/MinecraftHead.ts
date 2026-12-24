import { Avatar } from '@amberite/ui/components/base/Avatar'
import type { Html } from 'effect/ui/html'

/** A head render of a Minecraft account's skin. */
export const minecraftHead = (id: string) => `https://mc-heads.net/avatar/${id}/128`

/** A Minecraft account's head and name, in a row. */
export const minecraftName = <M>(
	h: Html.H<M>,
	{ id, name }: { readonly id: string; readonly name: string },
) => [
	Avatar(h, { key: `head-${id}`, props: { src: minecraftHead(id), size: '32px' } }),
	h.span
		.key(`name-${id}`)
		.class('min-w-0 flex-1 truncate font-semibold text-contrast')
		.children(name),
]
