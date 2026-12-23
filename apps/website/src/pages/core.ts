import type { Html } from 'effect/ui/html'

import { FilesTable } from '../components/FilesTable.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { releases } from '../lib/releases.ts'
import { origin } from '../lib/site.ts'

export const CorePage = <M>(h: Html.H<M>) => [
	h.h1('The Core.'),
	h.p
		.class('lead')
		.children(
			'The part you leave switched on. It runs your servers on a machine you own: a home PC, an old laptop, a VPS.',
		),
	h.div.style({ maxWidth: '760px' }).children(InstallCommand(h, { key: 'core-page' })),
	h.section(
		h.h2('Set it up'),
		h.ol(
			h.li(
				h.p(
					'Run the command above on the machine that will host: Linux, or a Mac with Apple silicon. It needs curl, python3 and minisign.',
				),
			),
			h.li(
				h.p('Make it a service, so it starts with the machine.'),
				InstallCommand(h, {
					key: 'core-setup',
					props: { command: 'sudo ~/.local/bin/copal setup' },
				}),
			),
			h.li(
				h.p(
					'Link it to your account. Run this as yourself, without sudo. It shows a code to enter in the App, under Settings, Cores, Add Core.',
				),
				InstallCommand(h, { key: 'core-login', props: { command: 'copal login' } }),
			),
		),
	),
	h.section(
		h.h2('Other ways'),
		h.p(
			'Windows: download the binary below, then run ',
			h.code('.\\copal-windows-x64.exe setup'),
			' in its folder. It asks for admin rights itself. Then run ',
			h.code('copal login'),
			' in a new terminal.',
		),
		h.p('Beta releases:'),
		InstallCommand(h, {
			key: 'core-beta',
			props: { command: `curl -fsSL ${origin}/install | sh -s -- --channel beta` },
		}),
	),
	h.section(
		h.h2('All downloads'),
		FilesTable(h, releases.core),
		h.p("The install script checks the release's signature before it runs anything."),
	),
]
