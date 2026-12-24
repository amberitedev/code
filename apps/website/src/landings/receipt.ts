import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { Heading, Row } from '../components/Row.ts'
import { SiteFooter } from '../components/SiteFooter.ts'
import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

const items = [
	{
		name: 'App',
		note: 'Mods, modpacks and shaders from Modrinth. Fabric, Quilt, NeoForge, Forge.',
	},
	{ name: 'Core', note: 'A server manager for a machine you own: home PC, old laptop, VPS.' },
	{ name: 'Connect', note: 'Friends join directly. No port forwarding.' },
	{ name: 'Sharing', note: 'Friends get your mods, and every update.' },
]

const Step = <M, B extends View.Children<M>, S extends View.Children<M>>(
	h: Html.H<M>,
	step: {
		readonly number: string
		readonly title: string
		readonly body: B
		readonly slip: S
	},
) =>
	h.li
		.class('step')
		.children(
			h.span.class('n').children(step.number),
			h.div.class('body').children(h.h3(step.title), step.body),
			h.div.class('paper slip').attr('aria-hidden', 'true').children(step.slip),
		)

/** The page is the bill for hosting a server for your friends. */
export const ReceiptLanding = <M>(h: Html.H<M>) =>
	h.div
		.key('receipt')
		.class('landing-receipt')
		.children(
			h.main(
				h.div.class('wrap hero').children(
					h.div
						.class('pitch')
						.children(
							h.h1('Here is the bill for hosting a Minecraft server for your friends.'),
							h.p(
								'Amberite is a free, open source Minecraft launcher. It installs your mods, runs servers on a computer you own, and lets friends join without port forwarding.',
							),
							h.div
								.class('cta')
								.children(
									DownloadButton(h, { key: 'receipt-top', props: { class: 'orange' } }),
									h.a.class('btn dark').attr('href', REPOSITORY_URL).children('Read the source'),
								),
						),
					h.div
						.class('feed')
						.attr('role', 'img')
						.attr(
							'aria-label',
							'A receipt: App, Core, Connect and Sharing, each 0.00. Total $0.00.',
						)
						.children(
							h.div
								.class('paper')
								.attr('aria-hidden', 'true')
								.children(
									h.div.class('c big').children('amberite'),
									h.div.class('c small').children('Minecraft launcher and server host'),
									h.hr,
									Row(h, 'ORDER AMB-0042', 'REV 3'),
									Row(h, '04 DEC 2026', '21:14'),
									h.hr,
									items.flatMap(({ name, note }) => [
										Heading(h, `1x ${name}`, '0.00').key(name),
										h.div.key(`${name}-note`).class('sub').children(note),
									]),
									h.hr,
									Row(h, 'MONTHLY FEE', '0.00'),
									Row(h, 'PER PLAYER SLOT', '0.00'),
									Row(h, 'PORTS FORWARDED', '0'),
									h.hr,
									Row(h, 'TOTAL', '$0.00').class('total'),
									h.hr,
									h.div
										.class('small')
										.children('YOU SUPPLY: one computer that stays on while your friends play.'),
									h.div.class('bar'),
									h.div.class('c small').children('AMB-0042 / OPEN SOURCE / KEEP THIS COPY'),
								),
						),
				),
				h.section
					.class('wrap band')
					.attr('aria-labelledby', 'how')
					.children(
						h.h2.attr('id', 'how').children('How it works'),
						h.ol.class('steps').children(
							Step(h, {
								number: '01',
								title: 'Get the App',
								body: [
									h.p(
										'The launcher for Windows and Linux. Build an instance from Modrinth: pick a Minecraft version, a loader and your mods.',
									),
									h.a
										.class('more label')
										.attr('href', AppRoute.App.href())
										.children('All downloads'),
								],
								slip: [
									Heading(h, 'INSTANCE', '0.00'),
									h.div('Driftwood SMP'),
									h.hr,
									Row(h, 'MINECRAFT', '1.21.4'),
									Row(h, 'LOADER', 'FABRIC'),
									Row(h, 'MODS', '44'),
									Row(h, 'SHADERS', '2'),
									Row(h, 'FROM', 'MODRINTH'),
								],
							}),
							Step(h, {
								number: '02',
								title: 'Install a Core',
								body: [
									h.p(
										'Run this on the computer that will host: a home PC, an old laptop or a VPS. ',
										h.a.attr('href', AppRoute.Core.href()).children('Set it up'),
										', enter the code it shows in the App, then create servers from your instance.',
									),
									InstallCommand(h, { key: 'receipt-install' }),
									h.a
										.class('more label')
										.attr('href', AppRoute.Core.href())
										.children('More about the Core'),
								],
								slip: [
									Heading(h, 'CORE ONLINE', '0.00'),
									h.div('attic-pc'),
									h.hr,
									h.div.class('c small').children('ENTER THIS CODE IN THE APP'),
									h.div.class('c code').children('K7QD-4MXR'),
									h.hr,
									Row(h, 'SERVER', 'DRIFTWOOD SMP'),
									h.div
										.class('r')
										.children(h.span('STATUS'), h.span.class('stamp').children('RUNNING')),
								],
							}),
							Step(h, {
								number: '03',
								title: 'Share with friends',
								body: [
									h.p(
										'Share the instance or the server. Friends get the mods and every update after. They join with no port forwarded: the two computers connect directly.',
									),
								],
								slip: [
									Heading(h, 'SHARE', '0.00'),
									h.div('Driftwood SMP / REV 3'),
									h.hr,
									Row(h, '+ Create 6.0.4', 'ADD'),
									Row(h, '~ Sodium 0.6.13', 'UPD'),
									h.hr,
									Row(h, 'SENT TO', 'MAYA, JON, PRIYA'),
									Row(h, 'PORTS FORWARDED', 'NONE'),
								],
							}),
						),
					),
				h.section
					.class('wrap end')
					.attr('aria-labelledby', 'due')
					.children(
						h.div(
							h.h2.attr('id', 'due').children('Total due: nothing.'),
							h.p(
								'No monthly fee and no per-player slots. You supply one computer that stays on while friends play.',
							),
						),
						DownloadButton(h, { key: 'receipt-end', props: { class: 'orange' } }),
					),
			),
			SiteFooter(h),
		)
