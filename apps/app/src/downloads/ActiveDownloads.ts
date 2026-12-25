import { LoadingBars } from '@amberite/client-runtime/queries/playing/LoadingBars'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import type { LoadingBar } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { PopupNotification } from '@amberite/ui/components/nav/PopupNotificationPanel'
import { DownloadToast } from '@amberite/ui/components/notifications/NotificationToast'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'

const messages = defineMessages({
	downloads: { id: 'app.action-bar.downloads', defaultMessage: 'Downloads' },
	hideDownloads: {
		id: 'app.action-bar.hide-downloads',
		defaultMessage: 'Hide active downloads',
	},
	showDownloads: {
		id: 'app.action-bar.show-downloads',
		defaultMessage: 'Show active downloads',
	},
})

/** What the task list shows already, or the App's own update, whose pill shows it. */
const SHOWN_ELSEWHERE: ReadonlySet<LoadingBar['kind']['_tag']> = new Set([
	'LauncherUpdate',
	'JavaDownload',
	'PackFileDownload',
	'PackDownload',
	'MinecraftDownload',
	'CopyInstance',
	'SharedInstancePublish',
])

/** The loading bars that get a popup, in an order that holds while they change. */
const activeDownloads = (bars: ReadonlyArray<LoadingBar>) =>
	bars
		.filter(({ kind }) => !SHOWN_ELSEWHERE.has(kind._tag))
		.toSorted((left, right) => left.id.localeCompare(right.id))

const Message = UiSchema.TaggedEnum({
	Hid: { id: Schema.String },
	ClickedToggle: { ids: Schema.Array(Schema.String) },
})

/**
 * What this machine is busy with besides installs, such as an export: one popup each, and the title
 * bar's button that hides them or brings back the hidden ones.
 */
const ActiveDownloadsNoDeps = Html.component({
	name: 'ActiveDownloads',
	model: Schema.Struct({ hidden: Schema.Array(Schema.String) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		bars: { query: LoadingBars, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
	},
}).make({
	init: () => ({ hidden: [] }),
	update: {
		Hid: ($, { id }) => $.evolve({ hidden: (hidden) => [...hidden, id] }),
		ClickedToggle: ($, { ids }) =>
			$.evolve({ hidden: ids.some((id) => $.model.hidden.includes(id)) ? [] : ids }),
	},
	view: (h, { hidden }) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const bytes = useFormatBytes(intl)
		const bars = AsyncResult.isSuccess(h.queries.bars) ? activeDownloads(h.queries.bars.value) : []
		const instances = AsyncResult.isSuccess(h.queries.instances) ? h.queries.instances.value : []
		const label = t(
			bars.some(({ id }) => hidden.includes(id)) ? messages.showDownloads : messages.hideDownloads,
		)
		return h.div.class('contents').children(
			bars.length > 0 &&
				Tooltip(h, {
					key: 'toggle',
					text: label,
					trigger: IconButton(h, {
						label,
						type: 'quiet',
						color: bars.some(({ id }) => hidden.includes(id)) ? 'brand' : undefined,
					})
						.on('click', Message.ClickedToggle({ ids: bars.map(({ id }) => id) }))
						.children(DownloadIcon(h)),
				}),
			bars
				.filter(({ id }) => !hidden.includes(id))
				.map((bar) => {
					const { id, kind, message, current, total } = bar
					const instance =
						'instanceId' in kind ? instances.find((each) => each.id === kind.instanceId) : undefined
					const name =
						'instanceName' in kind
							? kind.instanceName
							: 'packName' in kind
								? kind.packName
								: t(messages.downloads)
					const progress = total > 0 ? Math.max(0, Math.min(1, current / total)) : null
					const key = `icon:${id}`
					const iconClass = '!rounded-xl border border-solid border-surface-5'
					return PopupNotification(h)
						.key(id)
						.children(
							DownloadToast(h, {
								key: id,
								intl,
								name,
								text: message,
								icon:
									instance === undefined || instance.iconPath === null
										? Avatar(h, {
												key,
												props: {
													src: MinecraftServerIcon,
													alt: name,
													tintBy: name,
													size: '44px',
													noShadow: true,
													raised: true,
													class: iconClass,
												},
											})
										: InstanceIcon(h, {
												key,
												props: {
													instanceId: instance.id,
													name: instance.name,
													iconPath: instance.iconPath,
													size: '44px',
													noShadow: true,
													class: iconClass,
												},
											}),
								progress,
								progressLabel:
									kind._tag === 'PackImport'
										? `${bytes(Math.min(current, total), 1)} / ${bytes(total, 1)}`
										: `${Math.round((progress ?? 0) * 100)}%`,
								onDismiss: Message.Hid({ id }),
							}),
						)
				}),
		)
	},
})

export const ActiveDownloads = ActiveDownloadsNoDeps.pipe(
	Component.provide(Layer.mergeAll(LoadingBars.layer, LocalInstances.layer)),
)
