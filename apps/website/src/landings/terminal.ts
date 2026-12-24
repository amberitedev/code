import type { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { SiteFooter } from '../components/SiteFooter.ts'
import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

/** What the session prints after the install command. `kind` sets the colour of a line. */
const session: ReadonlyArray<{ text: string; kind?: 'cmd' | 'ok' | 'dim' }> = [
	{ text: 'Installed Copal 1.0.0 to ~/.local/bin/copal' },
	{ text: 'Set it up as a service with: sudo ~/.local/bin/copal setup', kind: 'dim' },
	{ text: 'sudo ~/.local/bin/copal setup', kind: 'cmd' },
	{ text: 'Set up. Next, as yourself and without sudo: copal login', kind: 'dim' },
	{ text: 'copal login', kind: 'cmd' },
	{ text: 'Your one-time code' },
	{ text: 'K7QD-4MXR   expires in 15 minutes' },
	{ text: 'Logged in. Account: maya', kind: 'ok' },
	{ text: 'cat bill.txt', kind: 'cmd' },
]

// The bill, 32 columns wide so it never wraps on a phone.
const width = 32
const rule = '-'.repeat(width)
const row = (left: string, right: string) => left + right.padStart(width - left.length)
const bill = [
	rule,
	'HOSTING FOR FRIENDS',
	'Driftwood SMP on attic-pc',
	rule,
	row('1x App', '0.00'),
	row('1x Core', '0.00'),
	row('1x Server', '0.00'),
	row('Sharing, every update', '0.00'),
	row('Direct join', '0.00'),
	rule,
	row('Monthly fee', '0.00'),
	row('Per player slot', '0.00'),
	row('Ports forwarded', '0'),
	rule,
].join('\n')
const supply = ['You supply: one computer that', 'stays on while friends play.'].join('\n')

const specs = [
	{
		part: 'App',
		does: 'Launcher. Installs mods, modpacks and shaders from Modrinth. Fabric, Quilt, NeoForge, Forge. Manages your Cores.',
		on: 'Windows, Linux',
		href: AppRoute.App.href(),
	},
	{
		part: 'Core',
		does: 'Server manager. One command installs it. Pair it by entering the code it shows into the App.',
		on: 'Home PC, old laptop, VPS',
		href: AppRoute.Core.href(),
	},
	{
		part: 'Servers',
		does: 'Build an instance (mods, loader, Minecraft version) and create servers from it on any Core.',
		on: 'Your Cores',
	},
	{
		part: 'Sharing',
		does: 'Share an instance or a server. Friends get the mods, and every update.',
		on: 'Friends with the App',
	},
	{
		part: 'Joining',
		does: 'Friends join with no port forwarded. The two computers connect directly.',
		on: 'No router settings',
	},
	{
		part: 'You supply',
		does: 'One computer that stays on while friends play.',
		on: 'Any machine you own',
	},
	{
		part: 'Cost',
		does: 'No monthly fee. No per-player slots. Open source.',
		on: '$0.00',
		href: REPOSITORY_URL,
	},
]

/**
 * The pitch beside a shell session that installs a Core and prints the bill. Only the install
 * command is live; the rest of the session is a static illustration.
 */
export const TerminalLanding = <M>(h: Html.H<M>) =>
	h.div
		.key('terminal')
		.class('landing-terminal')
		.children(
			h.main(
				h.section.class('wrap hero').children(
					h.div
						.class('pitch')
						.children(
							h.h1('A Minecraft launcher that hosts your friends for $0.'),
							h.p(
								'Amberite installs your mods from Modrinth and runs servers on a computer you own. Friends join with no port forwarded. Free and open source.',
							),
							h.div
								.class('cta')
								.children(
									DownloadButton(h, { key: 'terminal-top', props: { class: 'orange' } }),
									h.a.class('btn dark').attr('href', '#core').children('Run a Core'),
								),
						),
					h.figure
						.class('term')
						.attr('aria-label', 'Installing a Core in a terminal')
						.children(
							h.div.class('bar label').children(h.span('maya@attic-pc: ~'), h.span('sh')),
							h.div.class('screen').children(
								InstallCommand(h, { key: 'terminal-session' }),
								h.div.class('out').children(
									session.map(({ text, kind }, i) =>
										h.p
											.key(text)
											.class('line', kind)
											.style({ '--i': String(i) })
											.children(
												kind === 'cmd' &&
													h.span.class('ps').attr('aria-hidden', 'true').children('$ '),
												text,
											),
									),
								),
								h.pre
									.class('bill')
									.style({ '--i': String(session.length) })
									.children(
										`${bill}\n`,
										h.b(row('TOTAL', '$0.00')),
										`\n${rule}\n`,
										h.span.class('dim').children(supply),
									),
							),
						),
				),
				h.section
					.class('wrap sheet')
					.attr('aria-labelledby', 'spec')
					.children(
						h.h2.attr('id', 'spec').children('What it does'),
						h.dl(
							specs.map(({ part, does, on, href }) =>
								h.div
									.key(part)
									.class('spec')
									.children(
										h.dt(href === undefined ? part : h.a.attr('href', href).children(part)),
										h.dd(does),
										h.dd.class('on').children(on),
									),
							),
						),
					),
				h.section
					.class('wrap setup')
					.attr('id', 'core')
					.attr('aria-labelledby', 'core-title')
					.children(
						h.h2.attr('id', 'core-title').children('Set up a Core'),
						h.ol(
							h.li(
								h.span.class('n').children('01'),
								h.p('Get the App on the computer you play on.'),
							),
							h.li(
								h.span.class('n').children('02'),
								h.div(
									h.p('On the computer that stays on, run:'),
									InstallCommand(h, { key: 'terminal-setup' }),
								),
							),
							h.li(
								h.span.class('n').children('03'),
								h.p(
									h.a.attr('href', AppRoute.Core.href()).children('Set it up'),
									', then enter the code it shows into the App. Create a server and share it.',
								),
							),
						),
						h.p
							.class('more label')
							.children(
								h.a.attr('href', AppRoute.Core.href()).children('Core downloads and options'),
								h.a.attr('href', REPOSITORY_URL).children('Read the source'),
							),
					),
				h.section
					.class('wrap end')
					.attr('aria-labelledby', 'get')
					.children(
						h.h2.attr('id', 'get').children('Total due: $0.00.'),
						h.div
							.class('cta')
							.children(
								DownloadButton(h, { key: 'terminal-end', props: { class: 'orange' } }),
								h.a
									.class('btn dark')
									.attr('href', AppRoute.App.href())
									.children('All App downloads'),
							),
					),
			),
			h.div.class('foot').children(SiteFooter(h)),
		)
