import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { Heading, Row } from '../components/Row.ts'
import { SiteFooter } from '../components/SiteFooter.ts'
import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

const mods = ['Sodium', 'Lithium', "Farmer's Delight", 'Supplementaries', "Xaero's Minimap"]
const code = 'K7QD4MXR'

// The clock times are illustrative; the copy never claims how long setup takes.
const agenda = [
	{ id: 'download', time: '18:00', text: 'Download the App' },
	{ id: 'instance', time: '18:05', text: 'Build an instance' },
	{ id: 'core', time: '18:20', text: 'Install a Core' },
	{ id: 'pair', time: '18:24', text: 'Pair it' },
	{ id: 'server', time: '18:26', text: 'Create the server' },
	{ id: 'share', time: '18:30', text: 'Share it' },
	{ id: 'join', time: '19:00', text: 'Friends join' },
	{ id: 'bill', time: '23:40', text: 'The bill: $0.00' },
] as const

const Stop = <M, T extends View.Children<M>, F extends View.Children<M> = []>(
	h: Html.H<M>,
	id: (typeof agenda)[number]['id'],
	stop: { readonly title: string; readonly text: T; readonly figure?: F },
) =>
	h.li
		.attr('id', id)
		.class(id === 'bill' && 'due')
		.children(
			h.time(agenda.find((entry) => entry.id === id)?.time),
			h.div
				.class('body')
				.children(
					h.div.class('text').children(h.h3(stop.title), stop.text),
					stop.figure && h.div.class('fig').children(stop.figure),
				),
		)

const Sheet = <M>(h: Html.H<M>, rows: ReadonlyArray<readonly [string, string]>) =>
	h.dl
		.class('sheet')
		.children(rows.map(([name, value]) => h.div.key(name).children(h.dt(name), h.dd(value))))

/** One evening, from nothing installed to playing with friends, ending on the bill. */
export const EveningLanding = <M>(h: Html.H<M>) =>
	h.div
		.key('evening')
		.class('landing-evening')
		.children(
			h.main(
				h.section.class('wrap hero').children(
					h.div
						.class('pitch')
						.children(
							h.h1('A Minecraft launcher that hosts the server for your friends.'),
							h.p(
								'Amberite installs your mods from Modrinth, runs your server on a computer you own, and lets friends join with no port forwarded. Free and open source.',
							),
							h.div
								.class('cta')
								.children(
									DownloadButton(h, { key: 'evening-top', props: { class: 'orange' } }),
									h.a.class('btn dark').attr('href', '#evening').children('How an evening goes'),
								),
						),
					h.nav
						.class('agenda')
						.attr('aria-label', 'The evening')
						.children(
							h.span.class('label').children('Tonight'),
							h.ol(
								agenda.map(({ id, time, text }) =>
									h.li
										.key(id)
										.class(id === 'bill' && 'due')
										.children(h.a.attr('href', `#${id}`).children(h.time(time), text)),
								),
							),
						),
				),
				h.section
					.class('wrap evening')
					.attr('id', 'evening')
					.attr('aria-labelledby', 'evening-h')
					.children(
						h.h2.attr('id', 'evening-h').children('One evening, from nothing to playing'),
						h.ol.class('line').children(
							Stop(h, 'download', {
								title: 'Download the App',
								text: [
									h.p(
										'A desktop launcher for Windows and Linux. Mods, modpacks and shaders from Modrinth. ',
										h.a.attr('href', AppRoute.App.href()).children('About the App'),
										'.',
									),
									h.p.class('label').children('Fabric / Quilt / NeoForge / Forge'),
								],
							}),
							Stop(h, 'instance', {
								title: 'Build an instance',
								text: [h.p('Pick a loader and a Minecraft version, then add mods from Modrinth.')],
								figure: [
									h.dl
										.class('sheet')
										.children(
											h.div(h.dt('Instance'), h.dd('Driftwood SMP')),
											h.div(h.dt('Loader'), h.dd('Fabric, Minecraft 1.21.4')),
											h.div(
												h.dt('Mods'),
												h.dd(h.ul(mods.map((mod) => h.li.key(mod).children(mod)))),
											),
										),
								],
							}),
							Stop(h, 'core', {
								title: 'Install a Core on the spare PC',
								text: [
									h.p(
										'A Core is the server manager. Put it on any machine you own: a home PC, an old laptop, a VPS. One command.',
									),
								],
								figure: [
									InstallCommand(h, { key: 'evening-install' }),
									h.p(h.a.attr('href', AppRoute.Core.href()).children('More about the Core')),
								],
							}),
							Stop(h, 'pair', {
								title: 'Pair it with the code it shows',
								text: [
									h.p(
										h.a.attr('href', AppRoute.Core.href()).children('Set it up'),
										' and it shows a code. Type it into the App and the App manages that Core.',
									),
								],
								figure: [
									h.div
										.class('code')
										.attr('role', 'img')
										.attr('aria-label', `Example code ${code}`)
										.children([...code].map((char) => h.span.key(char).children(char))),
								],
							}),
							Stop(h, 'server', {
								title: 'Create the server',
								text: [
									h.p('Make a server from your instance. It runs on the Core with the same mods.'),
								],
								figure: [
									Sheet(h, [
										['Server', 'Driftwood SMP'],
										['From', `Driftwood SMP, ${mods.length} mods`],
										['Core', 'attic-pc'],
									]),
								],
							}),
							Stop(h, 'share', {
								title: 'Share it',
								text: [h.p('Friends get the mods, and every update after this one.')],
								figure: [Sheet(h, [['Shared with', 'Maya, Jon, Priya']])],
							}),
							Stop(h, 'join', {
								title: 'Friends join',
								text: [h.p('No port forwarded. Their computers connect straight to yours.')],
								figure: [
									Sheet(h, [
										['19:00', 'Maya joined'],
										['19:04', 'Jon joined'],
										['19:31', 'Priya joined'],
										['Ports', '0 forwarded'],
									]),
								],
							}),
							Stop(h, 'bill', {
								title: 'The bill for the evening',
								text: [
									h.p(
										'No monthly fee, no per-player slots. You supply one computer that stays on while friends play.',
									),
								],
								figure: [
									h.div
										.class('paper')
										.attr('role', 'img')
										.attr('aria-label', 'Sample receipt. Total $0.00.')
										.children(
											Heading(h, 'amberite', 'THU 03 DEC 23:40'),
											h.hr,
											Row(h, '1x App', '0.00'),
											Row(h, '1x Core on attic-pc', '0.00'),
											Row(h, '1x Server, Driftwood SMP', '0.00'),
											Row(h, '3x Friends joined', '0.00'),
											Row(h, `${mods.length}x Mods, kept in sync`, '0.00'),
											h.hr,
											Row(h, 'MONTHLY FEE', '0.00'),
											Row(h, 'PER PLAYER SLOT', '0.00'),
											Row(h, 'PORTS FORWARDED', '0'),
											h.hr,
											Row(h, 'TOTAL', '$0.00').class('total'),
											h.hr,
											h.div.class('sm').children('YOU SUPPLY: ONE COMPUTER. KEEP THIS COPY.'),
										),
									h.div
										.class('cta')
										.children(
											DownloadButton(h, { key: 'evening-end', props: { class: 'orange' } }),
											h.a
												.class('btn dark')
												.attr('href', REPOSITORY_URL)
												.children('Read the source'),
										),
								],
							}),
						),
					),
			),
			SiteFooter(h),
		)
