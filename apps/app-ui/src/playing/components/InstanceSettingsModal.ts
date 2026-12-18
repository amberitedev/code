import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { Instance } from '@amberite/contracts/engine'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/effect-ui/components/base/Checkbox'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { Textarea } from '@amberite/effect-ui/components/base/inputs/Textarea'
import { Toggle } from '@amberite/effect-ui/components/base/Toggle'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CoffeeIcon from '@modrinth/assets/icons/coffee.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import MonitorIcon from '@modrinth/assets/icons/monitor.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	type ActionFailed,
	ChangeInstanceIcon,
	EditInstance,
	RepairInstance,
	SetInstanceGroups,
} from '../commands.ts'
import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { loaderLabel } from '../instance.ts'
import { instanceUpdate, SettingsDraft, settingsDraft } from '../instanceSettings.ts'

const messages = defineMessages({
	header: { id: 'instance.settings.title', defaultMessage: 'Settings' },
	general: { id: 'instance.settings.tabs.general', defaultMessage: 'General' },
	installation: { id: 'instance.settings.tabs.installation', defaultMessage: 'Installation' },
	java: { id: 'instance.settings.tabs.java', defaultMessage: 'Java and memory' },
	window: { id: 'instance.settings.tabs.window', defaultMessage: 'Window' },
	hooks: { id: 'instance.settings.tabs.hooks', defaultMessage: 'Launch hooks' },
	name: { id: 'instance.settings.tabs.general.name', defaultMessage: 'Name' },
	icon: { id: 'instance.settings.tabs.general.icon', defaultMessage: 'Icon' },
	selectIcon: { id: 'instance.settings.tabs.general.icon.select', defaultMessage: 'Select icon' },
	removeIcon: { id: 'instance.settings.tabs.general.icon.remove', defaultMessage: 'Remove icon' },
	groups: { id: 'instance.settings.tabs.general.library-groups', defaultMessage: 'Library groups' },
	noGroups: {
		id: 'app.instance.settings.no-groups',
		defaultMessage: 'Make groups from the library to sort your instances.',
	},
	platform: { id: 'instance.settings.tabs.installation.platform', defaultMessage: 'Platform' },
	repair: { id: 'instance.settings.tabs.installation.repair.button', defaultMessage: 'Repair' },
	repairDescription: {
		id: 'app.instance.settings.repair.description',
		defaultMessage:
			'Installs Minecraft and the loader again, which fixes most launch problems. Your worlds and content stay.',
	},
	repairing: { id: 'app.instance.settings.repairing', defaultMessage: 'Repairing {name}' },
	custom: {
		id: 'app.instance.settings.custom',
		defaultMessage: 'Use custom settings for this instance',
	},
	javaPath: { id: 'instance.settings.tabs.java.java-installation', defaultMessage: 'Java path' },
	memory: { id: 'instance.settings.tabs.java.java-memory', defaultMessage: 'Memory (MB)' },
	launchArgs: {
		id: 'instance.settings.tabs.java.java-arguments',
		defaultMessage: 'Java arguments',
	},
	envVars: {
		id: 'instance.settings.tabs.java.environment-variables',
		defaultMessage: 'Environment variables',
	},
	onePerLine: { id: 'app.instance.settings.one-per-line', defaultMessage: 'One per line.' },
	fullscreen: { id: 'instance.settings.tabs.window.fullscreen', defaultMessage: 'Fullscreen' },
	width: { id: 'instance.settings.tabs.window.width', defaultMessage: 'Width' },
	height: { id: 'instance.settings.tabs.window.height', defaultMessage: 'Height' },
	preLaunch: { id: 'instance.settings.tabs.hooks.pre-launch', defaultMessage: 'Pre-launch' },
	wrapper: { id: 'instance.settings.tabs.hooks.wrapper', defaultMessage: 'Wrapper' },
	postExit: { id: 'instance.settings.tabs.hooks.post-exit', defaultMessage: 'Post-exit' },
	save: { id: 'app.instance.settings.save', defaultMessage: 'Save' },
	saved: { id: 'app.instance.settings.saved', defaultMessage: 'Saved' },
})

const SettingsTab = Schema.Literals(['general', 'installation', 'java', 'window', 'hooks'])
type SettingsTab = typeof SettingsTab.Type

const tabIcons = {
	general: SettingsIcon,
	installation: DownloadIcon,
	java: CoffeeIcon,
	window: MonitorIcon,
	hooks: CodeIcon,
} satisfies Record<SettingsTab, unknown>

const Message = UiSchema.TaggedEnum({
	PickedTab: { tab: SettingsTab },
	Edited: { draft: SettingsDraft },
	ToggledGroup: { groupId: Schema.String },
	ChangedGroups: {},
	ClickedRepair: {},
	Repairing: {},
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ChangedIcon: {},
	ClickedSave: {},
	Saved: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const InstanceSettingsModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const failed = Command.match({
	onSuccess: () => Message.Saved(),
	onFailure: (error: ActionFailed) => Message.Failed({ reason: error.reason }),
})

/**
 * The instance's own settings: its name and groups, a repair, and the Java, window and launch
 * hook settings that otherwise follow the App's. Edits save together; groups and repair act at once.
 */
const InstanceSettingsModalNoDeps = Html.component({
	name: 'InstanceSettingsModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({ tab: SettingsTab, draft: SettingsDraft }),
	message: Message,
	events: InstanceSettingsModalEvents,
	reads: { intl: I18n },
	queries: { groups: { query: InstanceGroups, args: () => ({}) } },
}).make({
	init: ({ props }) => ({ tab: 'general', draft: settingsDraft(props.instance) }),
	update: {
		PickedTab: ($, { tab }) => $.evolve({ tab }),
		Edited: ($, { draft }) => $.evolve({ draft }),
		ToggledGroup: ($, { groupId }) => {
			const current = AsyncResult.isSuccess($.queries.groups)
				? ($.queries.groups.value.memberships[$.props.instance.id] ?? [])
				: []
			return $.run(
				SetInstanceGroups.make({
					instanceId: $.props.instance.id,
					groupIds: current.includes(groupId)
						? current.filter((id) => id !== groupId)
						: [...current, groupId],
				}).pipe(
					Command.match({
						onSuccess: () => Message.ChangedGroups(),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
		},
		ChangedGroups: ($) => $.model,
		ClickedIcon: ($, { change }) =>
			$.run(
				ChangeInstanceIcon.make({ instanceId: $.props.instance.id, change }).pipe(
					Command.match({
						onSuccess: () => Message.ChangedIcon(),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		ChangedIcon: ($) => $.model,
		ClickedRepair: ($) =>
			$.run(
				RepairInstance.make({ instanceId: $.props.instance.id }).pipe(
					Command.match({
						onSuccess: () => Message.Repairing(),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		Repairing: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.repairing, { name: $.props.instance.name }),
						type: 'info',
						autoCloseMs: 4000,
					},
				}),
			).emit(InstanceSettingsModalEvents.Closed()),
		ClickedSave: ($) =>
			$.run(
				EditInstance.make({
					instanceId: $.props.instance.id,
					update: instanceUpdate($.model.draft),
				}).pipe(failed),
			),
		Saved: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.saved),
						type: 'success',
						autoCloseMs: 2000,
					},
				}),
			).emit(InstanceSettingsModalEvents.Closed()),
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		RequestedHide: ($) => $.emit(InstanceSettingsModalEvents.Closed()),
	},
	view: (h, { tab, draft }) => {
		const intl = h.reads.intl
		const instance = h.props.instance
		const edit = (change: Partial<SettingsDraft>) =>
			Message.Edited({ draft: { ...draft, ...change } })
		const label = (text: string, ...children: ReadonlyArray<View.Content<typeof Message.Type>>) =>
			h.label
				.class('flex flex-col gap-2')
				.children(h.span.class('font-semibold text-contrast').children(text), ...children)
		/** A section that follows the App's settings until its switch is on. */
		const custom = (
			key: string,
			on: boolean,
			onToggle: (on: boolean) => typeof Message.Type,
			...children: ReadonlyArray<View.Content<typeof Message.Type>>
		) =>
			h.div.class('flex flex-col gap-4').children(
				h.div.class('flex items-center justify-between gap-4').children(
					h.span.class('text-primary').children(intl.formatMessage(messages.custom)),
					Toggle(h, {
						key,
						value: on,
						label: intl.formatMessage(messages.custom),
						onInput: onToggle,
					}),
				),
				on && h.div.class('flex flex-col gap-4').children(...children),
			)
		const text = (key: string, value: string, onInput: (value: string) => typeof Message.Type) =>
			Input(h, { key, value, onInput: (next) => onInput(String(next ?? '')) })
		const number = (key: string, value: number, onInput: (value: number) => typeof Message.Type) =>
			Input(h, {
				key,
				value,
				type: 'number',
				onInput: (next) => onInput(Number(next ?? 0)),
			})
		const groups = AsyncResult.isSuccess(h.queries.groups) ? h.queries.groups.value : undefined
		const body =
			tab === 'general'
				? h.div.class('flex flex-col gap-6').children(
						h.div.class('flex flex-col gap-2').children(
							h.span
								.class('font-semibold text-contrast')
								.children(intl.formatMessage(messages.icon)),
							h.div.class('flex items-center gap-4').children(
								InstanceIcon(h, {
									props: {
										instanceId: instance.id,
										name: instance.name,
										iconPath: instance.iconPath,
										size: '64px',
									},
								}),
								Button(h, { loading: h.isRunning(ChangeInstanceIcon) })
									.on('click', Message.ClickedIcon({ change: 'pick' }))
									.children(intl.formatMessage(messages.selectIcon)),
								instance.iconPath !== null &&
									Button(h, {})
										.on('click', Message.ClickedIcon({ change: 'remove' }))
										.children(intl.formatMessage(messages.removeIcon)),
							),
						),
						label(
							intl.formatMessage(messages.name),
							text('name', draft.name, (name) => edit({ name })),
						),
						h.div.class('flex flex-col gap-2').children(
							h.span
								.class('font-semibold text-contrast')
								.children(intl.formatMessage(messages.groups)),
							groups === undefined || groups.groups.length === 0
								? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.noGroups))
								: groups.groups.map((group) =>
										Checkbox(h, {
											key: `group:${group.id}`,
											value: (groups.memberships[instance.id] ?? []).includes(group.id),
											label: group.name,
											onInput: () => Message.ToggledGroup({ groupId: group.id }),
										}),
									),
						),
					)
				: tab === 'installation'
					? h.div.class('flex flex-col gap-6').children(
							label(
								intl.formatMessage(messages.platform),
								h.span.class('text-primary').children(loaderLabel(instance)),
							),
							h.div.class('flex flex-col items-start gap-2').children(
								h.p
									.class('m-0 text-secondary')
									.children(intl.formatMessage(messages.repairDescription)),
								Button(h, { disabled: h.isRunning(RepairInstance) })
									.on('click', Message.ClickedRepair())
									.children(DownloadIcon(h), intl.formatMessage(messages.repair)),
							),
						)
					: tab === 'java'
						? h.div.class('flex flex-col gap-6').children(
								label(
									intl.formatMessage(messages.javaPath),
									custom(
										'custom-java',
										draft.javaPath !== null,
										(on) => edit({ javaPath: on ? '' : null }),
										text('java-path', draft.javaPath ?? '', (javaPath) => edit({ javaPath })),
									),
								),
								label(
									intl.formatMessage(messages.memory),
									custom(
										'custom-memory',
										draft.memory !== null,
										(on) => edit({ memory: on ? 4096 : null }),
										number('memory', draft.memory ?? 4096, (memory) => edit({ memory })),
									),
								),
								label(
									intl.formatMessage(messages.launchArgs),
									custom(
										'custom-args',
										draft.launchArgs !== null,
										(on) => edit({ launchArgs: on ? '' : null }),
										h.span
											.class('text-sm text-secondary')
											.children(intl.formatMessage(messages.onePerLine)),
										Textarea(h, {
											value: draft.launchArgs ?? '',
											onInput: (launchArgs) => edit({ launchArgs }),
										}),
									),
								),
								label(
									intl.formatMessage(messages.envVars),
									custom(
										'custom-env',
										draft.envVars !== null,
										(on) => edit({ envVars: on ? '' : null }),
										h.span
											.class('text-sm text-secondary')
											.children('NAME=value. ', intl.formatMessage(messages.onePerLine)),
										Textarea(h, {
											value: draft.envVars ?? '',
											onInput: (envVars) => edit({ envVars }),
										}),
									),
								),
							)
						: tab === 'window'
							? h.div.class('flex flex-col gap-6').children(
									label(
										intl.formatMessage(messages.fullscreen),
										custom(
											'custom-fullscreen',
											draft.fullscreen !== null,
											(on) => edit({ fullscreen: on ? true : null }),
											Checkbox(h, {
												key: 'fullscreen',
												value: draft.fullscreen === true,
												label: intl.formatMessage(messages.fullscreen),
												onInput: (fullscreen) => edit({ fullscreen }),
											}),
										),
									),
									custom(
										'custom-resolution',
										draft.resolution !== null,
										(on) => edit({ resolution: on ? { width: 854, height: 480 } : null }),
										h.div.class('grid grid-cols-2 gap-4').children(
											label(
												intl.formatMessage(messages.width),
												number('width', draft.resolution?.width ?? 854, (width) =>
													edit({ resolution: { width, height: draft.resolution?.height ?? 480 } }),
												),
											),
											label(
												intl.formatMessage(messages.height),
												number('height', draft.resolution?.height ?? 480, (height) =>
													edit({ resolution: { width: draft.resolution?.width ?? 854, height } }),
												),
											),
										),
									),
								)
							: custom(
									'custom-hooks',
									draft.hooks !== null,
									(on) => edit({ hooks: on ? { preLaunch: '', wrapper: '', postExit: '' } : null }),
									...(['preLaunch', 'wrapper', 'postExit'] as const).map((hook) =>
										label(
											intl.formatMessage(messages[hook]),
											text(`hook:${hook}`, draft.hooks?.[hook] ?? '', (value) =>
												edit({
													hooks: {
														preLaunch: draft.hooks?.preLaunch ?? '',
														wrapper: draft.hooks?.wrapper ?? '',
														postExit: draft.hooks?.postExit ?? '',
														[hook]: value,
													},
												}),
											),
										),
									),
								)
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: `${instance.name}: ${intl.formatMessage(messages.header)}`,
				width: '760px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('grid min-h-[420px] grid-cols-[12rem_1fr] gap-6').children(
					h.nav
						.class('flex flex-col gap-1')
						.attr('role', 'tablist')
						.children(
							SettingsTab.literals.map((each) =>
								h.button
									.key(each)
									.attrs({
										type: 'button',
										role: 'tab',
										'aria-selected': each === tab ? 'true' : 'false',
									})
									.class(
										'flex cursor-pointer items-center gap-2 rounded-xl border-none px-3 py-2 text-left font-semibold',
										each === tab
											? 'bg-button-bg text-contrast'
											: 'bg-transparent text-primary hover:bg-button-bg',
									)
									.on('click', Message.PickedTab({ tab: each }))
									.children(tabIcons[each](h).class('size-5'), intl.formatMessage(messages[each])),
							),
						),
					h.div.class('min-w-0').children(body),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, {})
						.on('click', Message.RequestedHide())
						.children(intl.formatMessage(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'brand', disabled: h.isRunning(EditInstance) })
						.on('click', Message.ClickedSave())
						.children(intl.formatMessage(messages.save)),
				),
			},
		})
	},
})

export const InstanceSettingsModal = InstanceSettingsModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceGroups.layer,
			SetInstanceGroups.layer,
			ChangeInstanceIcon.layer,
			RepairInstance.layer,
			EditInstance.layer,
		),
	),
)
