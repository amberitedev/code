import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DownloadButton } from '../components/DownloadButton.ts'
import { InstallCommand } from '../components/InstallCommand.ts'
import { Heading, Row } from '../components/Row.ts'
import { SiteFooter } from '../components/SiteFooter.ts'
import { REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

const Key = Schema.Literals(['host', 'connect', 'share'])

const switches = [
	{ key: 'host', name: 'Host', does: 'Run servers' },
	{ key: 'connect', name: 'Connect', does: 'Let friends in' },
	{ key: 'share', name: 'Share', does: 'Send the mods' },
] as const

const Message = UiSchema.TaggedEnum({ FlippedSwitch: { key: Key } })

/**
 * Amberite as a panel of three breakers, each lighting its own section. The built page has every
 * switch on, so it reads in full before the browser takes over.
 */
const Switches = Html.component({
	name: 'SwitchesLanding',
	model: Schema.Struct({ host: Schema.Boolean, connect: Schema.Boolean, share: Schema.Boolean }),
	message: Message,
}).make({
	init: () => ({ host: true, connect: true, share: true }),
	update: { FlippedSwitch: ($, { key }) => $.evolve({ [key]: !$.model[key] }) },
	view: (h, model) => {
		const count = switches.filter(({ key }) => model[key]).length
		const allOn = count === switches.length
		const onOff = (on: boolean) => (on ? 'on' : 'off')
		const part = (key: typeof Key.Type) =>
			h.section
				.class('wrap part', !model[key] && 'dark')
				.attr('id', key)
				.attr('aria-labelledby', `${key}-title`)
		const mark = (text: string) =>
			h.p
				.class('mark label')
				.children(
					h.i.attr('aria-hidden', 'true'),
					text,
					h.span.class('on').children('On'),
					h.span.class('off').children('Off'),
				)

		return h.div.class('landing-switches').children(
			h.main
				.class('board')
				.attr('data-host', onOff(model.host))
				.attr('data-connect', onOff(model.connect))
				.attr('data-share', onOff(model.share))
				.children(
					h.div.class('wrap hero').children(
						h.div
							.class('pitch')
							.children(
								h.h1('Three switches between you and a server your friends can join.'),
								h.p(
									'Amberite is a free, open source Minecraft launcher for Windows and Linux. It installs mods from Modrinth and hosts your servers on a computer you own.',
								),
								h.div
									.class('cta')
									.children(
										DownloadButton(h, { key: 'top', props: { class: 'orange' } }),
										h.a.class('btn dark').attr('href', REPOSITORY_URL).children('Read the source'),
									),
							),
						h.div.class('panel').children(
							h.div.class('breakers').children(
								switches.map(({ key, name, does }) =>
									h.button
										.key(key)
										.attr('type', 'button')
										.class('breaker')
										.attr('role', 'switch')
										.attr('aria-checked', model[key] ? 'true' : 'false')
										.attr('aria-controls', key)
										.on('click', Message.FlippedSwitch({ key }))
										.children(
											h.span.class('lever').attr('aria-hidden', 'true'),
											h.span.class('name').children(name),
											h.span.class('does').children(does),
											h.span.class('state label').attr('aria-hidden', 'true'),
										),
								),
							),
							h.div.class('slot').attr('aria-hidden', 'true'),
							h.div.class('feed').children(
								h.p
									.class('empty label')
									.attr('aria-hidden', 'true')
									.children('Paper waits. Switch all three on.'),
								h.div
									.class('paper')
									.attr('aria-hidden', allOn ? undefined : 'true')
									.children(
										Heading(h, 'AMBERITE', 'HOSTING BILL'),
										Row(h, 'Driftwood SMP', 'Sample'),
										h.hr,
										Row(h, '1x Launcher', '0.00'),
										Row(h, '1x Host, your Core', '0.00'),
										Row(h, '1x Connect', '0.00'),
										Row(h, '1x Share', '0.00'),
										h.hr,
										Row(h, 'Monthly fee', '0.00'),
										Row(h, 'Per player slot', '0.00'),
										Row(h, 'Ports forwarded', '0'),
										h.hr,
										Row(h, 'TOTAL', '$0.00').class('total'),
										h.div
											.class('small')
											.children('You supply one computer that stays on while friends play.'),
									),
							),
							h.p
								.class('status label')
								.attr('aria-live', 'polite')
								.children(`${count} of 3 on. ${allOn ? 'Bill printed.' : 'No bill yet.'}`),
						),
					),
					part('host').children(
						h.div
							.class('text')
							.children(
								mark('01 Host'),
								h.h2
									.attr('id', 'host-title')
									.children('A Core runs your servers on a machine you own.'),
								h.p(
									'The Core is a server manager. Install it on a home PC, an old laptop or a VPS with one command. The App manages it from there.',
								),
								h.a.class('more').attr('href', AppRoute.Core.href()).children('How the Core works'),
							),
						h.ol
							.class('steps')
							.children(
								h.li(
									h.span.class('n label').children('1'),
									h.div(h.b('Install the Core'), InstallCommand(h, { key: 'install' })),
								),
								h.li(
									h.span.class('n label').children('2'),
									h.div(
										h.b('Pair it'),
										h.span(
											h.a.attr('href', AppRoute.Core.href()).children('Set it up'),
											', then enter the code it shows in the App.',
										),
									),
								),
								h.li(
									h.span.class('n label').children('3'),
									h.div(
										h.b('Create a server'),
										h.span(
											'Build an instance with mods, loader and Minecraft version. Make servers from it.',
										),
									),
								),
							),
					),
					part('connect').children(
						h.div
							.class('text')
							.children(
								mark('02 Connect'),
								h.h2.attr('id', 'connect-title').children('Friends join with no port forwarded.'),
								h.p('Their computer connects straight to yours. Your router stays as it is.'),
							),
						h.div
							.class('links')
							.attr('aria-label', 'Sample connections')
							.children(
								['Maya', 'Jon', 'Priya'].map((friend) =>
									h.div
										.key(friend)
										.class('link')
										.children(
											h.span.class('end').children(friend),
											h.span.class('wire').children(h.span.class('label').children('Direct')),
											h.span.class('end').children('attic-pc'),
										),
								),
								h.div
									.class('tally')
									.children(
										h.div(h.b('0'), h.span.class('label').children('Ports forwarded')),
										h.div(h.b('0'), h.span.class('label').children('Router settings')),
									),
							),
					),
					part('share').children(
						h.div
							.class('text')
							.children(
								mark('03 Share'),
								h.h2
									.attr('id', 'share-title')
									.children('Share an instance or a server. Friends get the mods.'),
								h.p(
									'They get the exact mods, and every update after. Fabric, Quilt, NeoForge and Forge, all from Modrinth.',
								),
								h.a.class('more').attr('href', AppRoute.App.href()).children('About the App'),
							),
						h.div
							.class('paper slip')
							.children(
								Heading(h, 'SHARE', 'REV 3'),
								h.div('Driftwood SMP'),
								h.hr,
								Row(h, '+ Create', 'ADD'),
								Row(h, "+ Farmer's Delight", 'ADD'),
								Row(h, '~ Sodium', 'UPD'),
								h.hr,
								Row(h, 'SENT TO', 'MAYA, JON, PRIYA'),
							),
					),
					h.section
						.class('wrap get')
						.attr('aria-labelledby', 'get-title')
						.children(
							h.div(
								h.h2.attr('id', 'get-title').children('Total due: $0.00.'),
								h.p(
									'No monthly fee. No per-player slots. You supply one computer that stays on while friends play.',
								),
							),
							h.div
								.class('cta')
								.children(
									DownloadButton(h, { key: 'end', props: { class: 'orange' } }),
									h.a.class('btn dark').attr('href', AppRoute.Core.href()).children('Get the Core'),
								),
						),
				),
			SiteFooter(h),
		)
	},
})

export const SwitchesLanding = <M>(h: Html.H<M>) => Switches(h, { key: 'switches' })
