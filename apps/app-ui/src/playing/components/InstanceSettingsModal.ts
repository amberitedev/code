import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { ClientSettings } from '@amberite/client-runtime/queries/settings/ClientSettings'
import {
	IconConfig,
	Instance,
	ReleaseChannel,
	type SandboxOverrides,
} from '@amberite/contracts/engine'
import type { SandboxSettings } from '@amberite/contracts/settings'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/effect-ui/components/base/Checkbox'
import { IconEditorModal } from '@amberite/effect-ui/components/base/icon-editor-modal/IconEditorModal'
import { Chips } from '@amberite/effect-ui/components/base/Chips'
import { IconButton } from '@amberite/effect-ui/components/base/buttons/IconButton'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { Textarea } from '@amberite/effect-ui/components/base/inputs/Textarea'
import { Toggle } from '@amberite/effect-ui/components/base/Toggle'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/effect-ui/utils/loaders'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CoffeeIcon from '@modrinth/assets/icons/coffee.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import MonitorIcon from '@modrinth/assets/icons/monitor.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import ShieldIcon from '@modrinth/assets/icons/shield.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	type ActionFailed,
	ChangeInstanceIcon,
	EditInstance,
	PickFolder,
	RepairInstance,
	SetInstanceGroups,
} from '../commands.ts'
import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { Picker } from '../../components/Picker.ts'
import { loaderLabel } from '../instance.ts'
import { instanceUpdate, SettingsDraft, settingsDraft } from '../instanceSettings.ts'
import { newInstanceLoaders, offeredGameVersions } from '../newInstance.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import { GameVersions, LoaderGameVersions, LoaderVersions } from '../versions.ts'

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
	replaceIcon: {
		id: 'instance.settings.tabs.general.edit-icon.replace',
		defaultMessage: 'Replace icon',
	},
	createIcon: {
		id: 'instance.settings.tabs.general.edit-icon.create',
		defaultMessage: 'Create an icon',
	},
	editIcon: {
		id: 'instance.settings.tabs.general.edit-icon.edit-created',
		defaultMessage: 'Edit icon',
	},
	removeIcon: { id: 'instance.settings.tabs.general.icon.remove', defaultMessage: 'Remove icon' },
	groups: { id: 'instance.settings.tabs.general.library-groups', defaultMessage: 'Library groups' },
	noGroups: {
		id: 'app.instance.settings.no-groups',
		defaultMessage: 'Make groups from the library to sort your instances.',
	},
	platform: { id: 'instance.settings.tabs.installation.platform', defaultMessage: 'Platform' },
	gameVersion: { id: 'app.instance.settings.game-version', defaultMessage: 'Game version' },
	snapshots: { id: 'app.instance.settings.snapshots', defaultMessage: 'Show snapshots' },
	loaderVersion: { id: 'app.instance.settings.loader-version', defaultMessage: '{loader} version' },
	latestStable: {
		id: 'app.instance.settings.loader-version.stable',
		defaultMessage: 'Latest stable',
	},
	latest: { id: 'app.instance.settings.loader-version.latest', defaultMessage: 'Latest' },
	loadingVersions: {
		id: 'app.instance.settings.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	reinstallNote: {
		id: 'app.instance.settings.reinstall-note',
		defaultMessage: 'Saving a new platform or version installs the instance again.',
	},
	updateChannel: { id: 'app.instance.settings.update-channel', defaultMessage: 'Update channel' },
	updateChannelDescription: {
		id: 'app.instance.settings.update-channel.description',
		defaultMessage: 'The least stable versions offered when content updates.',
	},
	release: { id: 'app.instance.settings.update-channel.release', defaultMessage: 'Release' },
	beta: { id: 'app.instance.settings.update-channel.beta', defaultMessage: 'Beta' },
	alpha: { id: 'app.instance.settings.update-channel.alpha', defaultMessage: 'Alpha' },
	sandbox: { id: 'instance.settings.tabs.sandbox', defaultMessage: 'Sandbox' },
	sandboxInfo: {
		id: 'app.settings.sandbox.info.plain',
		defaultMessage:
			'The sandbox isolates Minecraft, limiting mods to your system files, .minecraft, and anything allowed below. Some mods may not work if the sandbox blocks access they need.',
	},
	sandboxInstance: {
		id: 'app.settings.sandbox.instance.title',
		defaultMessage: 'Sandbox instance',
	},
	sandboxInstanceDescription: {
		id: 'app.settings.sandbox.instance.description',
		defaultMessage: 'Launch this instance in a sandbox to restrict what mods can access.',
	},
	network: { id: 'app.settings.sandbox.network', defaultMessage: 'Access network' },
	networkDescription: {
		id: 'app.settings.sandbox.network.description',
		defaultMessage: 'Allows connections to the internet, multiplayer servers, and online services.',
	},
	downloads: {
		id: 'app.settings.sandbox.downloads',
		defaultMessage: 'Read-only access to downloads folder',
	},
	downloadsDescription: {
		id: 'app.settings.sandbox.downloads.description',
		defaultMessage: 'Allows mods to read files in your Downloads folder.',
	},
	documents: {
		id: 'app.settings.sandbox.documents',
		defaultMessage: 'Read-only access to documents folder',
	},
	documentsDescription: {
		id: 'app.settings.sandbox.documents.description',
		defaultMessage: 'Allows mods to read files in your Documents folder.',
	},
	folders: { id: 'app.settings.sandbox.folders', defaultMessage: 'Access other folders' },
	foldersDescription: {
		id: 'app.settings.sandbox.folders.description',
		defaultMessage:
			"Allows mods to read or modify files you choose. Only add folders you're comfortable giving them access to.",
	},
	folderPlaceholder: {
		id: 'app.settings.sandbox.folders.placeholder',
		defaultMessage: 'Path to folder...',
	},
	browse: { id: 'app.settings.sandbox.folders.browse', defaultMessage: 'Browse for a folder' },
	add: { id: 'app.settings.sandbox.folders.add', defaultMessage: 'Add' },
	removeFolder: { id: 'app.settings.sandbox.folders.remove', defaultMessage: 'Remove {path}' },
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

const SettingsTab = Schema.Literals([
	'general',
	'installation',
	'java',
	'window',
	'hooks',
	'sandbox',
])
type SettingsTab = typeof SettingsTab.Type

const tabIcons = {
	general: SettingsIcon,
	installation: DownloadIcon,
	java: CoffeeIcon,
	window: MonitorIcon,
	hooks: CodeIcon,
	sandbox: ShieldIcon,
} satisfies Record<SettingsTab, unknown>

const Message = UiSchema.TaggedEnum({
	PickedTab: { tab: SettingsTab },
	Edited: { draft: SettingsDraft },
	ToggledSnapshots: { snapshots: Schema.Boolean },
	ChangedFolder: { folder: Schema.String },
	ClickedBrowse: {},
	PickedFolder: { folder: Schema.NullOr(Schema.String) },
	ClickedAddFolder: {},
	ToggledGroup: { groupId: Schema.String },
	ChangedGroups: {},
	ClickedRepair: {},
	Repairing: {},
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ChangedIcon: {},
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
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
	model: Schema.Struct({
		tab: SettingsTab,
		draft: SettingsDraft,
		snapshots: Schema.Boolean,
		/** The folder being typed for the sandbox to allow. */
		folder: Schema.String,
		iconEditor: Schema.Boolean,
	}),
	message: Message,
	events: InstanceSettingsModalEvents,
	reads: { intl: I18n },
	queries: {
		groups: { query: InstanceGroups, args: () => ({}) },
		settings: { query: ClientSettings, args: () => ({}) },
		gameVersions: { query: GameVersions, args: () => ({}) },
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ model }) =>
				model.draft.loader === 'vanilla' ? undefined : { loader: model.draft.loader },
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ model }) =>
				model.draft.loader === 'vanilla'
					? undefined
					: { loader: model.draft.loader, gameVersion: model.draft.gameVersion },
		},
	},
}).make({
	init: ({ props }) => ({
		tab: 'general',
		draft: settingsDraft(props.instance),
		snapshots: false,
		folder: '',
		iconEditor: false,
	}),
	update: {
		PickedTab: ($, { tab }) => $.evolve({ tab }),
		Edited: ($, { draft }) => $.evolve({ draft }),
		ToggledSnapshots: ($, { snapshots }) => $.evolve({ snapshots }),
		ChangedFolder: ($, { folder }) => $.evolve({ folder }),
		ClickedBrowse: ($) =>
			$.run(PickFolder.make().pipe(Command.map((folder) => Message.PickedFolder({ folder })))),
		PickedFolder: ($, { folder }) => (folder === null ? $.model : $.evolve({ folder })),
		ClickedAddFolder: ($) => {
			const folder = $.model.folder.trim()
			const sandbox = $.model.draft.sandbox
			const paths = sandbox.extraPaths ?? []
			return folder === '' || paths.includes(folder)
				? $.model
				: $.evolve({
						folder: '',
						draft: { ...$.model.draft, sandbox: { ...sandbox, extraPaths: [...paths, folder] } },
					})
		},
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
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.run(
				SaveEditedIcon.make({ instanceId: $.props.instance.id, config, symbolAsset }).pipe(
					Command.match({
						onSuccess: () => Message.ToggledIconEditor({ open: false }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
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
					update: instanceUpdate($.model.draft, $.props.instance),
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
	view: (h, { tab, draft, snapshots, folder, iconEditor }) => {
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
		const installationForm = () => {
			const loaderGameVersions =
				draft.loader === 'vanilla'
					? 'any'
					: AsyncResult.isSuccess(h.queries.loaderGameVersions)
						? new Set(h.queries.loaderGameVersions.value)
						: undefined
			const offered = AsyncResult.isSuccess(h.queries.gameVersions)
				? offeredGameVersions(h.queries.gameVersions.value, loaderGameVersions, snapshots)
				: undefined
			const gameVersions =
				offered === undefined || offered.includes(draft.gameVersion)
					? offered
					: [draft.gameVersion, ...offered]
			const loaderVersions = AsyncResult.isSuccess(h.queries.loaderVersions)
				? h.queries.loaderVersions.value
				: []
			const loaderVersion = draft.loaderVersion ?? 'stable'
			const loaderOptions: ReadonlyArray<readonly [string, string]> = [
				['stable', intl.formatMessage(messages.latestStable)],
				['latest', intl.formatMessage(messages.latest)],
				...loaderVersions.map(({ id }) => [id, id] as const),
				...(loaderVersion === 'stable' ||
				loaderVersion === 'latest' ||
				loaderVersions.some(({ id }) => id === loaderVersion)
					? []
					: [[loaderVersion, loaderVersion] as const]),
			]
			const loaderName = formatLoaderLabel(draft.loader)
			return h.div.class('flex flex-col gap-4').children(
				label(
					intl.formatMessage(messages.platform),
					Chips(h, {
						items: newInstanceLoaders,
						selected: draft.loader,
						capitalize: false,
						formatLabel: formatLoaderLabel,
						onInput: (loader) =>
							edit({
								loader: loader ?? 'vanilla',
								loaderVersion: loader === 'vanilla' ? null : 'stable',
							}),
					}),
				),
				label(
					intl.formatMessage(messages.gameVersion),
					gameVersions === undefined
						? h.span.class('text-secondary').children(intl.formatMessage(messages.loadingVersions))
						: h.div.class('flex items-center gap-4').children(
								Picker(h, {
									key: 'game-version',
									label: intl.formatMessage(messages.gameVersion),
									value: draft.gameVersion,
									options: gameVersions.map((id) => [id, id] as const),
									onPick: (gameVersion) => edit({ gameVersion }),
								}),
								Checkbox(h, {
									key: 'snapshots',
									value: snapshots,
									label: intl.formatMessage(messages.snapshots),
									onInput: (snapshots) => Message.ToggledSnapshots({ snapshots }),
								}),
							),
				),
				draft.loader !== 'vanilla' &&
					label(
						intl.formatMessage(messages.loaderVersion, { loader: loaderName }),
						Picker(h, {
							key: 'loader-version',
							label: intl.formatMessage(messages.loaderVersion, { loader: loaderName }),
							value: loaderVersion,
							options: loaderOptions,
							onPick: (loaderVersion) => edit({ loaderVersion }),
						}),
					),
				h.p
					.class('m-0 text-sm text-secondary')
					.children(intl.formatMessage(messages.reinstallNote)),
			)
		}
		const sandboxForm = () => {
			const defaults: SandboxSettings | undefined = AsyncResult.isSuccess(h.queries.settings)
				? h.queries.settings.value.sandbox
				: undefined
			const overrides = draft.sandbox
			const customized = Object.values(overrides).some((value) => value !== null)
			const effective = {
				mode: overrides.mode ?? defaults?.mode ?? 'unrecognized',
				allowNetwork: overrides.allowNetwork ?? defaults?.allowNetwork ?? true,
				allowDownloads: overrides.allowDownloads ?? defaults?.allowDownloads ?? false,
				allowDocuments: overrides.allowDocuments ?? defaults?.allowDocuments ?? false,
				extraPaths: overrides.extraPaths ?? defaults?.extraPaths ?? [],
			}
			const setSandbox = (sandbox: SandboxOverrides) => edit({ sandbox })
			const toggleRow = (
				key: string,
				title: string,
				description: string,
				value: boolean,
				onInput: (value: boolean) => typeof Message.Type,
			) =>
				h.div
					.class('flex items-center justify-between gap-4')
					.children(
						h.div
							.class('flex min-w-0 flex-col gap-1')
							.children(
								h.span.class('font-semibold text-contrast').children(title),
								h.span.class('text-sm text-secondary').children(description),
							),
						Toggle(h, { key, value, label: title, onInput }),
					)
			const sandboxed = effective.mode !== 'never'
			return h.div.class('flex flex-col gap-6').children(
				h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.sandboxInfo)),
				custom(
					'custom-sandbox',
					customized,
					(on) =>
						setSandbox(
							on
								? effective
								: {
										mode: null,
										allowNetwork: null,
										allowDownloads: null,
										allowDocuments: null,
										extraPaths: null,
									},
						),
					toggleRow(
						'sandbox-mode',
						intl.formatMessage(messages.sandboxInstance),
						intl.formatMessage(messages.sandboxInstanceDescription),
						sandboxed,
						(on) => setSandbox({ ...overrides, mode: on ? 'always' : 'never' }),
					),
					h.div
						.class(
							'flex flex-col gap-4 border-0 border-t border-solid border-surface-5 pt-4 transition-opacity',
							!sandboxed && 'opacity-60',
						)
						.attr('inert', sandboxed ? undefined : '')
						.children(
							toggleRow(
								'sandbox-network',
								intl.formatMessage(messages.network),
								intl.formatMessage(messages.networkDescription),
								effective.allowNetwork,
								(allowNetwork) => setSandbox({ ...overrides, allowNetwork }),
							),
							toggleRow(
								'sandbox-downloads',
								intl.formatMessage(messages.downloads),
								intl.formatMessage(messages.downloadsDescription),
								effective.allowDownloads,
								(allowDownloads) => setSandbox({ ...overrides, allowDownloads }),
							),
							toggleRow(
								'sandbox-documents',
								intl.formatMessage(messages.documents),
								intl.formatMessage(messages.documentsDescription),
								effective.allowDocuments,
								(allowDocuments) => setSandbox({ ...overrides, allowDocuments }),
							),
							h.div.class('flex flex-col gap-2').children(
								h.span
									.class('font-semibold text-contrast')
									.children(intl.formatMessage(messages.folders)),
								h.span
									.class('text-sm text-secondary')
									.children(intl.formatMessage(messages.foldersDescription)),
								effective.extraPaths.map((path) =>
									h.div
										.key(`folder:${path}`)
										.class(
											'flex items-center gap-2 rounded-xl border border-solid border-surface-5 bg-surface-2 px-3 py-1.5',
										)
										.children(
											h.span.class('min-w-0 flex-1 truncate text-primary').children(path),
											IconButton(h, {
												label: intl.formatMessage(messages.removeFolder, { path }),
												type: 'quiet',
												size: 'sm',
											})
												.on(
													'click',
													setSandbox({
														...overrides,
														extraPaths: effective.extraPaths.filter((each) => each !== path),
													}),
												)
												.children(TrashIcon(h)),
										),
								),
								h.div.class('flex items-center gap-2').children(
									Input(h, {
										key: 'sandbox-folder',
										value: folder,
										placeholder: intl.formatMessage(messages.folderPlaceholder),
										wrapperClass: 'min-w-0 flex-1',
										onInput: (value) => Message.ChangedFolder({ folder: String(value ?? '') }),
									}),
									IconButton(h, { label: intl.formatMessage(messages.browse) })
										.on('click', Message.ClickedBrowse())
										.children(FolderSearchIcon(h)),
									Button(h, { disabled: folder.trim() === '' })
										.on('click', Message.ClickedAddFolder())
										.children(intl.formatMessage(messages.add)),
								),
							),
						),
				),
			)
		}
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
									.children(
										intl.formatMessage(
											instance.iconPath === null ? messages.selectIcon : messages.replaceIcon,
										),
									),
								Button(h, {})
									.on('click', Message.ToggledIconEditor({ open: true }))
									.children(
										intl.formatMessage(
											instance.iconConfig === null ? messages.createIcon : messages.editIcon,
										),
									),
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
							instance.link === null
								? installationForm()
								: label(
										intl.formatMessage(messages.platform),
										h.span.class('text-primary').children(loaderLabel(instance)),
									),
							label(
								intl.formatMessage(messages.updateChannel),
								h.span
									.class('text-sm text-secondary')
									.children(intl.formatMessage(messages.updateChannelDescription)),
								Chips(h, {
									items: ReleaseChannel.literals,
									selected: draft.updateChannel,
									capitalize: false,
									formatLabel: (channel) => intl.formatMessage(messages[channel]),
									onInput: (channel) => edit({ updateChannel: channel ?? 'release' }),
								}),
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
						: tab === 'sandbox'
							? sandboxForm()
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
														edit({
															resolution: { width, height: draft.resolution?.height ?? 480 },
														}),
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
										(on) =>
											edit({ hooks: on ? { preLaunch: '', wrapper: '', postExit: '' } : null }),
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
					IconEditorModal(h, {
						props: {
							open: iconEditor,
							config: instance.iconConfig,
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
			ClientSettings.layer,
			GameVersions.layer,
			LoaderGameVersions.layer,
			LoaderVersions.layer,
			PickFolder.layer,
			SetInstanceGroups.layer,
			ChangeInstanceIcon.layer,
			RecentIcons.layer,
			SaveEditedIcon.layer,
			RepairInstance.layer,
			EditInstance.layer,
		),
	),
)
