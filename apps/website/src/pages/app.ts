import type { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { FilesTable } from '../components/FilesTable.ts'
import { releases } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

export const AppPage = <M>(h: Html.H<M>) => [
	h.h1('The App.'),
	h.p
		.class('lead')
		.children(
			'A Minecraft launcher that installs your mods, runs your servers on a Core, and shares both with your friends.',
		),
	DownloadButton(h, { key: 'app-page' }),
	h.section(
		h.h2('What it does'),
		h.ul(
			h.li('Installs mods, modpacks and shaders from Modrinth.'),
			h.li(
				'Creates servers from an instance and runs them on a ',
				h.a.attr('href', AppRoute.Core.href()).children('Core'),
				'.',
			),
			h.li('Shares an instance or a server with friends, who get every update.'),
			h.li('Lets friends join with no port forwarded.'),
		),
	),
	h.section(
		h.h2('All downloads'),
		FilesTable(h, releases.app),
		h.p('Windows warns on install because the App is not signed yet.'),
	),
]
