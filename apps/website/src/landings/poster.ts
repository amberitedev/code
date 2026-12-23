import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { SiteFooter } from '../components/SiteFooter.ts'
import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

const bill = [
	{ item: 'App', detail: 'The launcher. Mods, modpacks and shaders from Modrinth.' },
	{ item: 'Core', detail: 'The server manager, on a machine you own.' },
	{ item: 'Servers', detail: 'Build an instance, create servers from it.' },
	{ item: 'Joining', detail: 'Friends connect straight to you. No port forwarded.' },
	{ item: 'Sharing', detail: 'Friends get your mods, and every update.' },
	{ item: 'Monthly fee', detail: 'There is none.' },
	{ item: 'Player slots', detail: 'No charge per player.' },
]

const Actions = <M>(h: Html.H<M>, key: string) =>
	h.div
		.class('cta')
		.children(
			DownloadButton(h, { key, props: { class: 'orange' } }),
			h.a.class('btn dark').attr('href', REPOSITORY_URL).children('Read the source'),
		)

const Entry = <M, C extends View.Children<M>>(h: Html.H<M>, name: string, about: C) =>
	h.div(h.dt(name), h.dd.children(about))

/** The total of the bill as the headline, the bill itself, then a short datasheet. */
export const PosterLanding = <M>(h: Html.H<M>) =>
	h.div
		.key('poster')
		.class('landing-poster')
		.children(
			h.main(
				h.section
					.class('wrap hero')
					.children(
						h.h1(
							h.span.class('total').children(h.span.class('cur').children('$'), '0.00'),
							' ',
							h.span.class('what').children('to host a Minecraft server for your friends.'),
						),
						h.div
							.class('pitch')
							.children(
								h.p(
									'Amberite is a free, open source Minecraft launcher. It runs your servers on a computer you own, and friends join with no port forwarded.',
								),
								Actions(h, 'poster-top'),
							),
					),
				h.section
					.class('wrap')
					.attr('aria-labelledby', 'bill')
					.children(
						h.h2.attr('id', 'bill').children('The bill'),
						h.table
							.class('bill')
							.children(
								h.thead(
									h.tr(
										h.th.attr('scope', 'col').class('label').children('Item'),
										h.th.attr('scope', 'col').class('label num').children('USD'),
									),
								),
								h.tbody(
									bill.map(({ item, detail }) =>
										h.tr
											.key(item)
											.children(
												h.th.attr('scope', 'row').children(`${item} `, h.span(detail)),
												h.td.class('num').children('0.00'),
											),
									),
								),
								h.tfoot(
									h.tr
										.class('sum')
										.children(
											h.th.attr('scope', 'row').children('Total'),
											h.td.class('num').children('$0.00'),
										),
									h.tr
										.class('supply')
										.children(
											h.th
												.attr('scope', 'row')
												.children(
													'You supply ',
													h.span('One computer that stays on while friends play.'),
												),
											h.td.class('num').children('yours'),
										),
								),
							),
					),
				h.section
					.class('wrap')
					.attr('aria-labelledby', 'sheet')
					.children(
						h.h2.attr('id', 'sheet').children('How it works'),
						h.dl
							.class('sheet')
							.children(
								Entry(h, 'App', [
									h.p(
										'A desktop launcher for Windows and Linux. Installs mods, modpacks and shaders from Modrinth. Fabric, Quilt, NeoForge, Forge.',
									),
									h.a
										.class('more label')
										.attr('href', AppRoute.App.href())
										.children('App and downloads'),
								]),
								Entry(h, 'Core', [
									h.p(
										'A server manager for a machine you own: home PC, old laptop, VPS. Install it with one command, set it up, then enter the code it shows into the App. Build an instance and create servers from it.',
									),
									h.a.class('more label').attr('href', AppRoute.Core.href()).children('Core setup'),
									h.div.class('install').children(InstallCommand(h, { key: 'poster-install' })),
								]),
								Entry(h, 'Joining', [
									h.p(
										'Friends join with no port forwarded. Their computer connects straight to yours.',
									),
								]),
								Entry(h, 'Sharing', [
									h.p(
										'Share an instance or a server. Friends get the mods, and every update after that.',
									),
								]),
							),
					),
				h.section
					.class('wrap end')
					.attr('aria-labelledby', 'due')
					.children(
						h.h2.attr('id', 'due').children('Total due: ', h.span('$0.00')),
						Actions(h, 'poster-end'),
					),
			),
			SiteFooter(h),
		)
