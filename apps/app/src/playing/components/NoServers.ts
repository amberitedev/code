import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SmartClickable } from '@amberite/ui/components/base/SmartClickable'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import ServerPlusIcon from '@modrinth/assets/icons/server-plus.svg?view'
import WorldIcon from '@modrinth/assets/icons/world.svg?view'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	create: { id: 'app.instance.worlds.empty.create', defaultMessage: 'Create your own server' },
	createAbout: {
		id: 'app.instance.worlds.empty.create-description',
		defaultMessage:
			'It gets the mods of {instance}, and follows every change you make to them. Friends join with the same instance.',
	},
	createButton: { id: 'app.instance.worlds.create-server', defaultMessage: 'Create server' },
	address: { id: 'app.instance.worlds.add-by-address', defaultMessage: 'Add by address' },
	addressAbout: {
		id: 'app.instance.worlds.empty.address-description',
		defaultMessage: 'A server you already play on.',
	},
	browse: { id: 'app.instance.worlds.browse-servers', defaultMessage: 'Browse servers' },
	browseAbout: {
		id: 'app.instance.worlds.empty.browse-description',
		defaultMessage: 'Find a public server to join.',
	},
	worlds: { id: 'app.instance.worlds.no-worlds-heading', defaultMessage: 'No worlds yet' },
	worldsAbout: {
		id: 'app.instance.worlds.no-worlds-description',
		defaultMessage: 'Singleplayer worlds you create in this instance will appear here.',
	},
})

const row = 'flex items-center gap-3 rounded-xl border border-surface-4 p-3'

const words = <M>(h: Html.H<M>, icon: Icon, title: string, about: string) => [
	h.div
		.class(
			'flex size-14 shrink-0 items-center justify-center rounded-lg bg-surface-4 text-contrast',
		)
		.children(icon(h).class('size-7').attr('aria-hidden', 'true')),
	h.div
		.class('flex min-w-0 flex-1 flex-col gap-0.5')
		.children(
			h.span.class('text-lg font-semibold text-contrast').children(title),
			h.span.class('text-base text-secondary').children(about),
		),
]

/**
 * What the Servers list shows with no server in it: the ways to get one, as rows where the servers
 * will be. Creating one is left out while `onCreate` is undefined.
 */
export const NoServers = <M>(
	h: Html.H<M>,
	{
		intl,
		instanceName,
		browseHref,
		onCreate,
		onAddByAddress,
	}: {
		readonly intl: VIntl
		readonly instanceName: string
		readonly browseHref: string
		readonly onCreate: M | undefined
		readonly onAddByAddress: M
	},
) => {
	const t = intl.formatMessage
	const press = 'smart-clickable:highlight-on-hover border-solid bg-surface-3'
	const other = '[--active-scale:0.985] [--hover-brightness:1.25]'
	return h.div.class('flex w-full flex-col gap-2').children(
		onCreate !== undefined &&
			h.div
				.class(row, 'flex-wrap border-dashed bg-surface-2')
				.children(
					...words(
						h,
						ServerPlusIcon,
						t(messages.create),
						t(messages.createAbout, { instance: instanceName }),
					),
					Button(h, { type: 'colored', color: 'brand', size: 'xl' })
						.on('click', onCreate)
						.children(ServerPlusIcon(h).attr('aria-hidden', 'true'), t(messages.createButton)),
				),
		h.div.class('grid grid-cols-1 gap-2 md:grid-cols-2').children(
			SmartClickable(h, {
				class: other,
				clickable: h.button
					.class('rounded-xl')
					.attrs({ type: 'button', 'aria-label': t(messages.address) })
					.on('click', onAddByAddress),
				children: [
					h.div
						.class(row, press)
						.children(...words(h, GlobeIcon, t(messages.address), t(messages.addressAbout))),
				],
			}),
			SmartClickable(h, {
				class: other,
				clickable: h.a
					.class('rounded-xl')
					.attrs({ href: browseHref, 'aria-label': t(messages.browse) }),
				children: [
					h.div
						.class(row, press)
						.children(...words(h, CompassIcon, t(messages.browse), t(messages.browseAbout))),
				],
			}),
		),
	)
}

/** What the Singleplayer list shows with no world in it. */
export const NoWorlds = <M>(h: Html.H<M>, intl: VIntl) =>
	h.div
		.class(row, 'border-dashed bg-surface-2')
		.children(
			...words(
				h,
				WorldIcon,
				intl.formatMessage(messages.worlds),
				intl.formatMessage(messages.worldsAbout),
			),
		)
