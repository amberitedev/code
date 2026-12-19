import type { Html } from 'effect/ui/html'

export const ServerPlayerCount = <M>(
	h: Html.H<M>,
	{
		currentPlayers,
		maxPlayers,
	}: { readonly currentPlayers: number; readonly maxPlayers: number; readonly online: boolean },
) =>
	h.div
		.class('flex gap-1 text-sm font-medium')
		.children(`${currentPlayers} / ${maxPlayers} Players `)
