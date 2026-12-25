import { ReleaseChannel } from '@amberite/contracts/engine'
import { IconConfig } from '@amberite/contracts/engine'
import { Cores } from '@amberite/client-runtime/core'
import { Restarts } from '@amberite/contracts/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { SaveBanner } from '@amberite/ui/components/servers/SaveBanner'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsToggleRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import PaletteIcon from '@modrinth/assets/icons/palette.svg?view'
import TransferIcon from '@modrinth/assets/icons/transfer.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChangeInstanceIcon } from '../../../playing/commands.ts'
import { RecentIcons, SaveEditedIcon } from '../../../playing/icons.ts'
import {
	DEFAULT_PREFERENCES,
	Preferences,
	ServerPreferences,
	writePreferences,
} from '../../preferences.ts'
import { answer } from '../../servers.ts'
import { ServerIcon } from '../ServerIcon.ts'
import { onCore } from '../../onCore.ts'
import {
	PageEvents,
	pageProps,
	savedToast,
	ServerPerformance,
	target,
	targetOf,
	toast,
} from './calls.ts'

const messages = defineMessages({
	updateChannel: { id: 'hosting.settings.update-channel', defaultMessage: 'Update channel' },
	release: { id: 'hosting.settings.update-channel.release', defaultMessage: 'Release' },
	beta: { id: 'hosting.settings.update-channel.beta', defaultMessage: 'Beta' },
	alpha: { id: 'hosting.settings.update-channel.alpha', defaultMessage: 'Alpha' },
	releaseDescription: {
		id: 'hosting.settings.update-channel.release.description',
		defaultMessage: 'Only release versions will be shown as available updates.',
	},
	betaDescription: {
		id: 'hosting.settings.update-channel.beta.description',
		defaultMessage: 'Release and beta versions will be shown as available updates.',
	},
	alphaDescription: {
		id: 'hosting.settings.update-channel.alpha.description',
		defaultMessage: 'Release, beta, and alpha versions will be shown as available updates.',
	},
	selectUpdateChannel: {
		id: 'hosting.settings.update-channel.select',
		defaultMessage: 'Select update channel',
	},
	restartOnCrash: {
		id: 'hosting.settings.auto-restart-on-crash.title',
		defaultMessage: 'Restart on crash',
	},
	restartOnCrashDescription: {
		id: 'hosting.settings.auto-restart-on-crash.description',
		defaultMessage: 'Automatically restart your server when it crashes after starting.',
	},
	warnOnContent: {
		id: 'hosting.settings.warn-environment-changes.title',
		defaultMessage: 'Warn about incompatible or required content',
	},
	warnOnContentDescription: {
		id: 'hosting.settings.warn-environment-changes.description',
		defaultMessage:
			'Ask for confirmation before enabling content on an unsupported side or disabling it on a required side.',
	},
})

const Message = UiSchema.TaggedEnum({
	Typed: { name: Schema.String },
	PickedChannel: { updateChannel: ReleaseChannel },
	ToggledCrash: { crash: Schema.Boolean },
	ToggledPreference: { preferences: Preferences },
	/** The Core's name for the server, or its channel, changed: what was typed over it goes. */
	NameChanged: {},
	ChannelChanged: {},
	ClickedReset: {},
	ClickedSave: {},
	Saved: {},
	FailedSave: {},
	ToggledIconMenu: { open: Schema.Boolean },
	ToggledIconEditor: { open: Schema.Boolean },
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ChangedIcon: { change: Schema.Literals(['pick', 'remove']), changed: Schema.Boolean },
	FailedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ToggledDelete: { open: Schema.Boolean },
	ConfirmedDelete: {},
})

/** Saves what changed: on the Core, and the preferences on this computer. */
class SaveServer extends Command.Service<SaveServer>()('servers/SaveServer', {
	args: {
		...target,
		name: Schema.NullOr(Schema.String),
		updateChannel: Schema.NullOr(ReleaseChannel),
		restarts: Schema.NullOr(Restarts),
		preferences: Schema.NullOr(Preferences),
	},
	success: Message,
	invalidates: ({ coreId, serverId }) => [
		ServerPerformance.entry({ coreId, serverId }),
		ServerPreferences.entry({ serverId }),
	],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, name, updateChannel, restarts, preferences }) =>
					Effect.gen(function* () {
						if (name !== null || updateChannel !== null || restarts !== null)
							yield* onCore(cores, coreId, (core) =>
								Effect.gen(function* () {
									if (name !== null || updateChannel !== null)
										yield* core.EditServer({ serverId, name, updateChannel })
									if (restarts !== null) yield* core.SetRestarts({ serverId, restarts })
								}),
							)
						if (preferences !== null)
							yield* Effect.sync(() => writePreferences(serverId, preferences))
					}).pipe(
						Effect.tapCause((cause) => Effect.logError('Could not save the server', cause)),
						answer(
							() => Message.Saved(),
							() => Message.FailedSave(),
						),
					),
		),
	)
}

/** A server's name, icon, update channel, crash restarts and preferences, and the way to delete it. */
export const GeneralSettings = Html.component({
	name: 'ServerGeneralSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({
		name: Schema.NullOr(Schema.String),
		updateChannel: Schema.NullOr(ReleaseChannel),
		crash: Schema.NullOr(Schema.Boolean),
		preferences: Schema.NullOr(Preferences),
		iconMenu: Schema.Boolean,
		iconEditor: Schema.Boolean,
		deleting: Schema.Boolean,
	}),
	message: Message,
	events: PageEvents,
	reads: { intl: I18n },
	queries: {
		performance: { query: ServerPerformance, args: ({ props }) => targetOf(props) },
		preferences: {
			query: ServerPreferences,
			args: ({ props }) => ({ serverId: props.server.serverId }),
		},
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
	},
})
	.make({
		init: () => ({
			name: null,
			updateChannel: null,
			crash: null,
			preferences: null,
			iconMenu: false,
			iconEditor: false,
			deleting: false,
		}),
		subscriptions: ({ props }) => [
			Subscription.make('name', props.server.name, () => Stream.make(Message.NameChanged())),
			Subscription.make('channel', props.server.updateChannel, () =>
				Stream.make(Message.ChannelChanged()),
			),
		],
		update: {
			Typed: ($, { name }) => $.evolve({ name }),
			PickedChannel: ($, { updateChannel }) => $.evolve({ updateChannel }),
			ToggledCrash: ($, { crash }) => $.evolve({ crash }),
			ToggledPreference: ($, { preferences }) => $.evolve({ preferences }),
			NameChanged: ($) => $.evolve({ name: null }),
			ChannelChanged: ($) => $.evolve({ updateChannel: null }),
			ClickedReset: ($) =>
				$.evolve({ name: null, updateChannel: null, crash: null, preferences: null }),
			ClickedSave: ($) => {
				const { name, updateChannel, crash, preferences } = $.model
				const { server } = $.props
				const performance = $.queries.performance
				return $.run(
					SaveServer.make({
						...targetOf($.props),
						name: name === null || name === server.name ? null : name,
						updateChannel: updateChannel === server.updateChannel ? null : updateChannel,
						restarts:
							crash === null || !AsyncResult.isSuccess(performance)
								? null
								: { ...performance.value.restarts, crash },
						preferences,
					}).pipe(Command.afterRefetch('10 seconds')),
				)
			},
			Saved: ($) => $.evolve({ crash: null, preferences: null }).send(Notifications, savedToast()),
			FailedSave: ($) =>
				$.send(
					Notifications,
					toast(
						'error',
						'Failed to update server settings',
						'An error occurred while attempting to update your server settings.',
					),
				),
			ToggledIconMenu: ($, { open }) => $.evolve({ iconMenu: open }),
			ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open, iconMenu: false }),
			ClickedIcon: ($, { change }) =>
				$.evolve({ iconMenu: false }).run(
					ChangeInstanceIcon.make({
						where: { _tag: 'Core', coreId: $.props.coreId, name: $.props.coreName },
						instanceId: $.props.server.serverId,
						change,
					}).pipe(
						Command.match({
							onSuccess: (changed) => Message.ChangedIcon({ change, changed }),
							onFailure: () => Message.FailedIcon({ change }),
						}),
					),
				),
			SavedIcon: ($, { config, symbolAsset }) =>
				$.run(
					SaveEditedIcon.make({
						where: { _tag: 'Core', coreId: $.props.coreId, name: $.props.coreName },
						instanceId: $.props.server.serverId,
						config,
						symbolAsset,
					}).pipe(
						Command.match({
							onSuccess: () => Message.ChangedIcon({ change: 'pick', changed: true }),
							onFailure: () => Message.FailedIcon({ change: 'pick' }),
						}),
					),
				),
			ChangedIcon: ($, { change, changed }) =>
				changed
					? $.evolve({ iconEditor: false }).send(
							Notifications,
							change === 'pick'
								? toast(
										'success',
										'Server icon updated',
										'Your server icon was successfully changed.',
									)
								: toast('success', 'Server icon reset', 'Your server icon was successfully reset.'),
						)
					: $.model,
			FailedIcon: ($, { change }) =>
				$.send(
					Notifications,
					change === 'pick'
						? toast('error', 'Upload failed', 'Failed to upload server icon.')
						: toast('error', 'Reset failed', 'Failed to reset server icon.'),
				),
			ToggledDelete: ($, { open }) => $.evolve({ deleting: open }),
			ConfirmedDelete: ($) => $.evolve({ deleting: false }).emit(PageEvents.Deleting()),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { server, coreId, coreName } = h.props
			const name = model.name ?? server.name
			const updateChannel = model.updateChannel ?? server.updateChannel
			const savedCrash = AsyncResult.isSuccess(h.queries.performance)
				? h.queries.performance.value.restarts.crash
				: undefined
			const crash = model.crash ?? savedCrash
			const savedPreferences = AsyncResult.getOrElse(
				h.queries.preferences,
				() => DEFAULT_PREFERENCES,
			)
			const preferences = model.preferences ?? savedPreferences
			const changed =
				name !== server.name ||
				updateChannel !== server.updateChannel ||
				crash !== savedCrash ||
				preferences.ramAsNumber !== savedPreferences.ramAsNumber ||
				preferences.warnOnIncompatibleContent !== savedPreferences.warnOnIncompatibleContent
			const saving = h.isRunning(SaveServer)
			const changingIcon = h.isRunning(ChangeInstanceIcon) || h.isRunning(SaveEditedIcon)
			const config = server.icon?.config ?? null
			const stopFirst =
				server.power === 'stopped' || server.power === 'crashed' || server.power === 'killed'
					? undefined
					: 'Stop the server before deleting it.'
			const label = (text: string) =>
				h.span.class('text-lg font-semibold text-contrast').children(text)
			const iconActions = [
				{
					id: 'upload',
					label: 'Upload icon',
					icon: UploadIcon,
					onPick: Message.ClickedIcon({ change: 'pick' }),
				},
				{
					id: 'create',
					label: config === null ? 'Create an icon' : 'Edit created icon',
					icon: PaletteIcon,
					onPick: Message.ToggledIconEditor({ open: true }),
				},
				{
					id: 'reset',
					label: 'Reset icon',
					icon: TransferIcon,
					onPick: Message.ClickedIcon({ change: 'remove' }),
				},
			]
			const serverIcon = (key: string) =>
				ServerIcon(h, {
					key,
					props: {
						coreId,
						coreName,
						serverId: server.serverId,
						icon: server.icon,
						size: '112px',
					},
				})
			return h.div.class('flex flex-1 flex-col').children(
				h.div.class('flex flex-col gap-6').children(
					h.div.class('flex flex-col-reverse justify-start gap-6 sm:flex-row sm:gap-16').children(
						h.div.class('flex min-w-0 max-w-[500px] grow flex-col gap-2.5').children(
							h.label
								.attr('for', 'server-name-field')
								.class('self-start')
								.children(label('Server name')),
							Input(h, {
								key: 'name',
								id: 'server-name-field',
								value: name,
								maxlength: 48,
								autocomplete: 'off',
								wrapperClass: 'w-full',
								onInput: (value) => Message.Typed({ name: String(value ?? '') }),
							}),
							name === '' &&
								h.span.class('font-medium text-red').children('Server name cannot be empty.'),
						),
						h.div.class('flex flex-col gap-2.5').children(
							label('Icon'),
							h.div
								.class('flex items-center gap-4 sm:hidden')
								.children(
									h.div
										.class(changingIcon && 'brightness-[0.50]')
										.children(serverIcon('phone-icon')),
									h.div
										.class('flex min-w-0 flex-col gap-2')
										.children(
											iconActions.map(({ id, label, icon, onPick }) =>
												Button(h, { disabled: changingIcon })
													.key(id)
													.on('click', onPick)
													.children(icon(h).attr('aria-hidden', 'true'), label),
											),
										),
								),
							ActionMenu(h, {
								key: 'icon-menu',
								label: 'Edit icon',
								open: model.iconMenu,
								align: 'end',
								onOpenChange: (open) => Message.ToggledIconMenu({ open }),
								options: iconActions,
								view: (menu) =>
									menu.button(
										h.button
											.attrs({ type: 'button', 'aria-label': 'Edit icon' })
											.disabled(changingIcon)
											.class(
												'group relative m-0 hidden w-fit cursor-pointer appearance-none border-none bg-transparent p-0 transition-transform active:scale-95 sm:block',
											)
											.children(
												h.div
													.class(
														'transition-[filter] group-hover:brightness-[0.50]',
														changingIcon && 'brightness-[0.50]',
													)
													.children(serverIcon('icon')),
												h.div
													.class(
														'absolute inset-0 flex items-center justify-center',
														!changingIcon && 'opacity-0 group-hover:opacity-100',
													)
													.children(
														(changingIcon ? LoaderCircleIcon : EditIcon)(h)
															.class('h-10 w-10 text-primary')
															.attr('aria-hidden', 'true'),
													),
											),
									),
							}),
						),
					),
					h.div.class('flex flex-col gap-2.5').children(
						label(t(messages.updateChannel)),
						SegmentedControl(h, {
							label: t(messages.selectUpdateChannel),
							items: ReleaseChannel.literals.map((channel) => ({
								value: channel,
								label: t(messages[channel]),
							})),
							value: updateChannel,
							onSelect: (updateChannel) => Message.PickedChannel({ updateChannel }),
						}),
						h.span.children(t(messages[`${updateChannel}Description`])),
					),
					crash !== undefined &&
						SettingsToggleRow(h, {
							id: 'restart-on-crash',
							title: t(messages.restartOnCrash),
							description: t(messages.restartOnCrashDescription),
							value: crash,
							onInput: (crash) => Message.ToggledCrash({ crash }),
						}),
					SettingsToggleRow(h, {
						id: 'warn-on-incompatible-content',
						title: t(messages.warnOnContent),
						description: t(messages.warnOnContentDescription),
						value: preferences.warnOnIncompatibleContent,
						onInput: (warnOnIncompatibleContent) =>
							Message.ToggledPreference({
								preferences: { ...preferences, warnOnIncompatibleContent },
							}),
					}),
					SettingsToggleRow(h, {
						id: 'ram-as-bytes',
						title: 'RAM as bytes',
						description: 'Show RAM usage in bytes instead of a percentage.',
						value: preferences.ramAsNumber,
						onInput: (ramAsNumber) =>
							Message.ToggledPreference({ preferences: { ...preferences, ramAsNumber } }),
					}),
					h.div.class('flex items-center justify-between gap-4').children(
						h.div
							.class('flex flex-col gap-1')
							.children(
								label('Delete server'),
								h.span.children(
									'Removes the server with its world, files, and backups. This cannot be undone.',
								),
							),
						HoverTip(h, {
							key: 'delete',
							text: stopFirst,
							labelled: false,
							trigger: Button(h, {
								type: 'colored',
								color: 'red',
								disabled: stopFirst !== undefined,
							})
								.class('shrink-0')
								.on('click', Message.ToggledDelete({ open: true }))
								.children(TrashIcon(h).attr('aria-hidden', 'true'), 'Delete server'),
						}),
					),
					h.div
						.class('flex flex-col gap-2.5 pb-10')
						.children(
							label('Info'),
							h.div
								.class(
									'card-surface flex flex-col gap-2.5 rounded-[20px] border-surface-5 p-4 shadow-none',
								)
								.children(
									h.div
										.class(
											'flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4',
										)
										.children(
											h.span.class('sm:mt-1').children('Server ID'),
											CopyCode(h, { key: 'server-id', props: { text: server.serverId } }),
										),
								),
						),
				),
				((changed && name !== '') || saving) &&
					SaveBanner(h, {
						saving: saving || server.installing,
						onReset: Message.ClickedReset(),
						onSave: Message.ClickedSave(),
					}),
				ConfirmModal(h, {
					key: 'delete',
					props: {
						open: model.deleting,
						title: 'Delete this server?',
						description: `${server.name} will be deleted with its world, files, and backups. This cannot be undone.`,
						proceedLabel: 'Delete server',
						hasToType: true,
						confirmationText: server.name,
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDelete(),
						Hide: () => Message.ToggledDelete({ open: false }),
						AfterHide: () => undefined,
					},
				}),
				IconEditorModal(h, {
					key: 'icon-editor',
					props: {
						open: model.iconEditor,
						config,
						recents: AsyncResult.isSuccess(h.queries.recentIcons)
							? h.queries.recentIcons.value
							: [],
						saving: h.isRunning(SaveEditedIcon),
					},
					onEmit: {
						Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
						Hide: () => Message.ToggledIconEditor({ open: false }),
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerPerformance.layer,
				ServerPreferences.layer,
				RecentIcons.layer,
				SaveServer.layer,
				ChangeInstanceIcon.layer,
				SaveEditedIcon.layer,
			),
		),
	)
