import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { WatchClientSettings, WatchSharedSettings } from '@amberite/client-runtime/queries/desktop'
import {
	IconConfig,
	Instance,
	InstanceUpdate,
	ModLoader,
	ReleaseChannel,
} from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Chips } from '@amberite/ui/components/base/Chips'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { Slider } from '@amberite/ui/components/base/Slider'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { TabbedModal, type TabbedModalTab } from '@amberite/ui/components/modal/TabbedModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CoffeeIcon from '@modrinth/assets/icons/coffee.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import HammerIcon from '@modrinth/assets/icons/hammer.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import PaletteIcon from '@modrinth/assets/icons/palette.svg?view'
import PencilIcon from '@modrinth/assets/icons/pencil.svg?view'
import RotateClockwiseIcon from '@modrinth/assets/icons/rotate-clockwise.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import ShieldIcon from '@modrinth/assets/icons/shield.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import WindowIcon from '@modrinth/assets/icons/window.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { JavaVersions, RecommendedJava, SystemMemory } from '../../java/java.ts'
import { JavaSelector } from '../../java/JavaSelector.ts'
import { SettingsTab } from '../../settings/message.ts'
import { ChangeInstanceIcon, EditInstance, RepairInstance, SetInstanceGroups } from '../commands.ts'
import { RecentIcons, SaveEditedIcon } from '../icons.ts'
import {
	CustomSection,
	customizes,
	DraftField,
	draftUpdate,
	formatArgs,
	formatEnvVars,
	resetSection,
	SettingsSection,
} from '../instanceSettings.ts'
import { newInstanceLoaders, offeredGameVersions } from '../newInstance.ts'
import { GameVersions, LoaderGameVersions, LoaderVersions } from '../versions.ts'
import { SandboxSettingsForm } from './SandboxSettingsForm.ts'

const messages = defineMessages({
	header: { id: 'instance.settings.title', defaultMessage: 'Settings' },
	instanceCategory: { id: 'instance.settings.sidebar.label.instance', defaultMessage: 'Instance' },
	gameCategory: { id: 'instance.settings.sidebar.label.game', defaultMessage: 'Game' },
	general: { id: 'instance.settings.tabs.general', defaultMessage: 'General' },
	installation: { id: 'instance.settings.tabs.installation', defaultMessage: 'Installation' },
	sandbox: { id: 'instance.settings.tabs.sandbox', defaultMessage: 'Sandboxing' },
	java: { id: 'instance.settings.tabs.java.label', defaultMessage: 'Java and memory' },
	window: { id: 'instance.settings.tabs.window.label', defaultMessage: 'Window' },
	hooks: { id: 'instance.settings.tabs.hooks.label', defaultMessage: 'Launch hooks' },
	name: { id: 'instance.settings.tabs.general.name', defaultMessage: 'Name' },
	icon: { id: 'instance.settings.tabs.general.icon', defaultMessage: 'Icon' },
	editIcon: { id: 'instance.settings.tabs.general.edit-icon', defaultMessage: 'Edit icon' },
	selectIcon: {
		id: 'instance.settings.tabs.general.edit-icon.select',
		defaultMessage: 'Select icon',
	},
	replaceIcon: {
		id: 'instance.settings.tabs.general.edit-icon.replace',
		defaultMessage: 'Replace icon',
	},
	createIcon: {
		id: 'instance.settings.tabs.general.edit-icon.create',
		defaultMessage: 'Create an icon',
	},
	editCreatedIcon: {
		id: 'instance.settings.tabs.general.edit-icon.edit-created',
		defaultMessage: 'Edit icon',
	},
	removeIcon: {
		id: 'instance.settings.tabs.general.edit-icon.remove',
		defaultMessage: 'Remove icon',
	},
	duplicateInstance: {
		id: 'instance.settings.tabs.general.duplicate-instance',
		defaultMessage: 'Duplicate instance',
	},
	duplicateDescription: {
		id: 'instance.settings.tabs.general.duplicate-instance.description',
		defaultMessage: 'Creates a copy of this instance, including worlds, configs, mods, etc.',
	},
	duplicateButton: {
		id: 'instance.settings.tabs.general.duplicate-button',
		defaultMessage: 'Duplicate',
	},
	updateChannel: {
		id: 'instance.settings.tabs.general.update-channel',
		defaultMessage: 'Update channel',
	},
	selectUpdateChannel: {
		id: 'instance.settings.tabs.general.update-channel.select',
		defaultMessage: 'Select update channel',
	},
	release: {
		id: 'instance.settings.tabs.general.update-channel.release',
		defaultMessage: 'Release',
	},
	beta: { id: 'instance.settings.tabs.general.update-channel.beta', defaultMessage: 'Beta' },
	alpha: { id: 'instance.settings.tabs.general.update-channel.alpha', defaultMessage: 'Alpha' },
	releaseDescription: {
		id: 'instance.settings.tabs.general.update-channel.release.description',
		defaultMessage: 'Only release versions will be shown as available updates.',
	},
	betaDescription: {
		id: 'instance.settings.tabs.general.update-channel.beta.description',
		defaultMessage: 'Release and beta versions will be shown as available updates.',
	},
	alphaDescription: {
		id: 'instance.settings.tabs.general.update-channel.alpha.description',
		defaultMessage: 'Release, beta, and alpha versions will be shown as available updates.',
	},
	groups: { id: 'instance.settings.tabs.general.library-groups', defaultMessage: 'Library groups' },
	noGroups: {
		id: 'app.instance.settings.no-groups',
		defaultMessage: 'Make groups from the library to sort your instances.',
	},
	deleteInstance: {
		id: 'instance.settings.tabs.general.delete',
		defaultMessage: 'Delete instance',
	},
	deleteDescription: {
		id: 'instance.settings.tabs.general.delete.description',
		defaultMessage:
			'Permanently deletes an instance from your device, including your worlds, configs, and all installed content. Be careful, as once you delete an instance there is no way to recover it.',
	},
	deleteButton: {
		id: 'instance.settings.tabs.general.delete.button',
		defaultMessage: 'Delete instance',
	},
	editInstallation: {
		id: 'installation-settings.edit-installation.title',
		defaultMessage: 'Edit installation',
	},
	editWarning: {
		id: 'installation-settings.edit.warning-instance',
		defaultMessage:
			"We don't recommend editing your installation settings after installing content. If you want to edit them, be cautious as it may cause issues.",
	},
	loaderVersion: { id: 'installation-settings.loader-version', defaultMessage: '{loader} version' },
	searchGameVersion: {
		id: 'installation-settings.search-game-version',
		defaultMessage: 'Search game version',
	},
	repairInstance: {
		id: 'installation-settings.repair.instance-title',
		defaultMessage: 'Repair instance',
	},
	repairDescription: {
		id: 'installation-settings.repair.instance-description',
		defaultMessage:
			'Reinstalls Minecraft dependencies and checks for corruption. This may resolve issues if your game is not launching due to launcher-related errors.',
	},
	repairing: { id: 'app.instance.settings.repairing', defaultMessage: 'Repairing {name}' },
	usingDefaults: {
		id: 'instance.settings.source.using-app-defaults',
		defaultMessage: 'Using the defaults from your app settings.',
	},
	usingCustom: {
		id: 'instance.settings.source.using-custom',
		defaultMessage: 'Using custom settings for this instance',
	},
	appSettings: { id: 'instance.settings.source.app-settings', defaultMessage: 'App settings' },
	customize: { id: 'instance.settings.source.customize', defaultMessage: 'Customize' },
	resetToDefaults: {
		id: 'instance.settings.source.reset-to-defaults',
		defaultMessage: 'Reset to app defaults',
	},
	sandboxHeading: {
		id: 'instance.settings.tabs.sandbox.settings-heading',
		defaultMessage: 'Sandboxing settings',
	},
	javaHeading: {
		id: 'instance.settings.tabs.java.settings-heading',
		defaultMessage: 'Java and memory settings',
	},
	windowHeading: {
		id: 'instance.settings.tabs.window.settings-heading',
		defaultMessage: 'Window settings',
	},
	hooksHeading: {
		id: 'instance.settings.tabs.hooks.settings-heading',
		defaultMessage: 'Launch hooks settings',
	},
	memory: { id: 'instance.settings.tabs.java.java-memory', defaultMessage: 'Memory allocation' },
	javaInstallation: {
		id: 'instance.settings.tabs.java.java-installation',
		defaultMessage: 'Java installation',
	},
	recommendedJava: {
		id: 'instance.settings.tabs.java.recommended-java-version',
		defaultMessage: 'Java {version} is recommended for the Minecraft version of this instance.',
	},
	javaPathPlaceholder: {
		id: 'instance.settings.tabs.java.java-path-placeholder',
		defaultMessage: '/path/to/java',
	},
	javaArgs: { id: 'instance.settings.tabs.java.java-arguments', defaultMessage: 'Java arguments' },
	javaArgsPlaceholder: {
		id: 'instance.settings.tabs.java.enter-java-arguments',
		defaultMessage: 'Enter Java arguments...',
	},
	envVars: {
		id: 'instance.settings.tabs.java.environment-variables',
		defaultMessage: 'Environment variables',
	},
	envVarsPlaceholder: {
		id: 'instance.settings.tabs.java.enter-environment-variables',
		defaultMessage: 'Enter environmental variables...',
	},
	fullscreen: { id: 'instance.settings.tabs.window.fullscreen', defaultMessage: 'Fullscreen' },
	fullscreenDescription: {
		id: 'instance.settings.tabs.window.fullscreen.description',
		defaultMessage: 'Make the game start in full screen when launched (using options.txt).',
	},
	width: { id: 'instance.settings.tabs.window.width', defaultMessage: 'Width' },
	widthDescription: {
		id: 'instance.settings.tabs.window.width.description',
		defaultMessage: 'The width of the game window when launched.',
	},
	enterWidth: { id: 'instance.settings.tabs.window.width.enter', defaultMessage: 'Enter width...' },
	height: { id: 'instance.settings.tabs.window.height', defaultMessage: 'Height' },
	heightDescription: {
		id: 'instance.settings.tabs.window.height.description',
		defaultMessage: 'The height of the game window when launched.',
	},
	enterHeight: {
		id: 'instance.settings.tabs.window.height.enter',
		defaultMessage: 'Enter height...',
	},
	preLaunch: { id: 'instance.settings.tabs.hooks.pre-launch', defaultMessage: 'Pre-launch' },
	preLaunchDescription: {
		id: 'instance.settings.tabs.hooks.pre-launch.description',
		defaultMessage: 'Ran before the instance is launched.',
	},
	preLaunchEnter: {
		id: 'instance.settings.tabs.hooks.pre-launch.enter',
		defaultMessage: 'Enter pre-launch command...',
	},
	wrapper: { id: 'instance.settings.tabs.hooks.wrapper', defaultMessage: 'Wrapper' },
	wrapperDescription: {
		id: 'instance.settings.tabs.hooks.wrapper.description',
		defaultMessage: 'Wrapper command for launching Minecraft.',
	},
	wrapperEnter: {
		id: 'instance.settings.tabs.hooks.wrapper.enter',
		defaultMessage: 'Enter wrapper command...',
	},
	postExit: { id: 'instance.settings.tabs.hooks.post-exit', defaultMessage: 'Post-exit' },
	postExitDescription: {
		id: 'instance.settings.tabs.hooks.post-exit.description',
		defaultMessage: 'Ran after the game closes.',
	},
	postExitEnter: {
		id: 'instance.settings.tabs.hooks.post-exit.enter',
		defaultMessage: 'Enter post-exit command...',
	},
	hookVariables: {
		id: 'instance.settings.tabs.hooks.variables.description',
		defaultMessage:
			'Hooks run in the working directory of the instance, with the following variables:',
	},
	instName: {
		id: 'instance.settings.tabs.hooks.variables.inst-name.description',
		defaultMessage: '$INST_NAME: The name of the instance',
	},
	instId: {
		id: 'instance.settings.tabs.hooks.variables.inst-id.description',
		defaultMessage: "$INST_ID: The name of the instance's folder",
	},
	instDir: {
		id: 'instance.settings.tabs.hooks.variables.inst-dir.description',
		defaultMessage: "$INST_DIR: The absolute path to the instance's folder",
	},
	instMcDir: {
		id: 'instance.settings.tabs.hooks.variables.inst-mc-dir.description',
		defaultMessage: '$INST_MC_DIR: An alias for $INST_DIR',
	},
	instJava: {
		id: 'instance.settings.tabs.hooks.variables.inst-java.description',
		defaultMessage: '$INST_JAVA: The absolute path to the java binary',
	},
	instJavaArgs: {
		id: 'instance.settings.tabs.hooks.variables.inst-java-args.description',
		defaultMessage: '$INST_JAVA_ARGS: The JVM Arguments provided to the game',
	},
})

const isSection = Schema.is(SettingsSection)

const MIN_MEMORY_MB = 512
const FIRST_SNAP_POINT_MB = 2048

/** The App settings tab that holds the defaults a section follows. */
const appSettingsTab = {
	sandbox: 'sandbox',
	java: 'javaAndMemory',
	window: 'window',
	hooks: 'launchHooks',
} as const satisfies Record<CustomSection, SettingsTab>

/** The installation an edit picks, before it saves. */
const InstallDraft = Schema.Struct({
	loader: ModLoader,
	gameVersion: Schema.String,
	/** A loader version's id, or null for the newest stable one. */
	loaderVersion: Schema.NullOr(Schema.String),
	snapshots: Schema.Boolean,
})

const Message = UiSchema.TaggedEnum({
	PickedTab: { tab: Schema.String },
	Changed: { update: InstanceUpdate },
	Typed: { field: DraftField, text: Schema.String },
	Committed: { field: DraftField },
	SlidMemory: { memory: Schema.Number },
	Customized: { section: CustomSection },
	Reset: { section: CustomSection },
	ClickedAppSettings: { section: CustomSection },
	ToggledGroup: { groupId: Schema.String },
	ToggledIconMenu: { open: Schema.Boolean },
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	EditedInstall: { draft: Schema.NullOr(InstallDraft) },
	SavedInstall: {},
	ClickedRepair: {},
	Repairing: {},
	ClickedDuplicate: {},
	ClickedDelete: {},
	Done: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})
type Message = typeof Message.Type

export const InstanceSettingsModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/** Duplicate and delete are the instance page's, which confirms a delete. */
	Duplicate: {},
	Delete: {},
	/** Close, then open the App settings on the tab a section follows. */
	OpenAppSettings: { tab: SettingsTab },
})

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: (error: { readonly reason: string }) => Message.Failed({ reason: error.reason }),
})

/**
 * The instance's own settings, as the old App's tabbed modal: its name, icon and update channel,
 * its installation, and the sandbox, Java, window and launch hook settings that follow the App's
 * until a section is customized. Every change saves at once; typed fields save when they lose focus.
 */
const InstanceSettingsModalNoDeps = Html.component({
	name: 'InstanceSettingsModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({
		tab: SettingsSection,
		/** Typed text not yet saved, by field. */
		drafts: Schema.Record(Schema.String, Schema.String),
		/** Memory while the slider drags, saved once it rests. */
		memory: Schema.NullOr(Schema.Number),
		/** Sections switched to custom that set no value of their own yet. */
		customized: Schema.Array(CustomSection),
		install: Schema.NullOr(InstallDraft),
		iconMenu: Schema.Boolean,
		iconEditor: Schema.Boolean,
	}),
	message: Message,
	events: InstanceSettingsModalEvents,
	reads: { intl: I18n },
	queries: {
		groups: { query: InstanceGroups, args: () => ({}) },
		client: { query: WatchClientSettings, args: () => ({}) },
		shared: { query: WatchSharedSettings, args: () => ({}) },
		systemMemory: { query: SystemMemory, args: () => ({}) },
		recommendedJava: {
			query: RecommendedJava,
			args: ({ props }) => ({ instanceId: props.instance.id }),
		},
		javaVersions: { query: JavaVersions, args: () => ({}) },
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
		gameVersions: {
			query: GameVersions,
			args: ({ model }) => (model.install === null ? undefined : {}),
		},
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ model }) =>
				model.install === null || model.install.loader === 'vanilla'
					? undefined
					: { loader: model.install.loader },
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ model }) =>
				model.install === null || model.install.loader === 'vanilla'
					? undefined
					: { loader: model.install.loader, gameVersion: model.install.gameVersion },
		},
	},
}).make({
	init: () => ({
		tab: 'general',
		drafts: {},
		memory: null,
		customized: [],
		install: null,
		iconMenu: false,
		iconEditor: false,
	}),
	update: {
		PickedTab: ($, { tab }) => (isSection(tab) ? $.evolve({ tab, install: null }) : $.model),
		Changed: ($, { update }) =>
			$.run(EditInstance.make({ instanceId: $.props.instance.id, update }).pipe(done)),
		Typed: ($, { field, text }) => $.evolve({ drafts: { ...$.model.drafts, [field]: text } }),
		Committed: ($, { field }) => {
			const text = $.model.drafts[field]
			const { [field]: _, ...drafts } = $.model.drafts
			const fallback = AsyncResult.isSuccess($.queries.client)
				? $.queries.client.value.gameResolution
				: { width: 854, height: 480 }
			const update =
				text === undefined ? null : draftUpdate(field, text, $.props.instance, fallback)
			return update === null
				? $.evolve({ drafts })
				: $.evolve({ drafts }).run(
						EditInstance.make({ instanceId: $.props.instance.id, update }).pipe(done),
					)
		},
		SlidMemory: ($, { memory }) => $.evolve({ memory }),
		Customized: ($, { section }) =>
			$.evolve({ customized: [...$.model.customized.filter((each) => each !== section), section] }),
		Reset: ($, { section }) =>
			$.evolve({
				customized: $.model.customized.filter((each) => each !== section),
				...(section === 'java' ? { memory: null } : {}),
				drafts: {},
			}).run(
				EditInstance.make({
					instanceId: $.props.instance.id,
					update: resetSection(section),
				}).pipe(done),
			),
		ClickedAppSettings: ($, { section }) =>
			$.emit(InstanceSettingsModalEvents.OpenAppSettings({ tab: appSettingsTab[section] })),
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
				}).pipe(done),
			)
		},
		ToggledIconMenu: ($, { open }) => $.evolve({ iconMenu: open }),
		ClickedIcon: ($, { change }) =>
			$.evolve({ iconMenu: false }).run(
				ChangeInstanceIcon.make({ instanceId: $.props.instance.id, change }).pipe(done),
			),
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open, iconMenu: false }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.run(
				SaveEditedIcon.make({ instanceId: $.props.instance.id, config, symbolAsset }).pipe(
					Command.match({
						onSuccess: () => Message.ToggledIconEditor({ open: false }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		EditedInstall: ($, { draft }) => $.evolve({ install: draft }),
		SavedInstall: ($) => {
			const draft = $.model.install
			if (draft === null) return $.model
			const { instance } = $.props
			const loaderVersion = draft.loader === 'vanilla' ? null : (draft.loaderVersion ?? 'stable')
			return $.evolve({ install: null }).run(
				EditInstance.make({
					instanceId: instance.id,
					update: {
						...(draft.loader === instance.loader ? {} : { loader: draft.loader }),
						...(draft.gameVersion === instance.gameVersion
							? {}
							: { gameVersion: draft.gameVersion }),
						...(loaderVersion === instance.loaderVersion ? {} : { loaderVersion }),
					},
				}).pipe(done),
			)
		},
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
		ClickedDuplicate: ($) => $.emit(InstanceSettingsModalEvents.Duplicate()),
		ClickedDelete: ($) => $.emit(InstanceSettingsModalEvents.Delete()),
		Done: ($) => $.evolve({ memory: null }),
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
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const instance = h.props.instance
		const client = AsyncResult.isSuccess(h.queries.client) ? h.queries.client.value : undefined
		const shared = AsyncResult.isSuccess(h.queries.shared) ? h.queries.shared.value : undefined
		const draft = (field: DraftField, saved: string) => model.drafts[field] ?? saved
		/** An input that saves its text when it loses focus. */
		const draftInput = (
			field: DraftField,
			saved: string,
			options: { readonly label: string; readonly placeholder?: string; readonly type?: 'number' },
		) =>
			Input(h, {
				key: field,
				id: `instance-${field}`,
				value: draft(field, saved),
				placeholder: options.placeholder,
				autocomplete: 'off',
				wrapperClass: options.type === 'number' ? undefined : 'w-full',
				...(options.type === undefined ? {} : { type: options.type }),
				inputAttrs: { 'aria-label': options.label },
				onInput: (text) => Message.Typed({ field, text: String(text ?? '') }),
				input: (input) => input.on('change', Message.Committed({ field })),
			})
		const heading = (text: string) =>
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(text)

		/**
		 * The line over a section that follows the App: where its values come from, a way to the App
		 * settings and to customize, or back to the defaults. While it follows the App, its fields
		 * show the App's values and take no input.
		 */
		const sourced = <R = never>(
			section: CustomSection,
			title: string,
			...children: ReadonlyArray<View.Content<Message, R>>
		) => {
			const custom = customizes(instance, section) || model.customized.includes(section)
			return h.div.class('flex flex-col gap-6').children(
				h.div
					.class(
						'flex items-center justify-between gap-4 border-0 border-b border-solid border-surface-5 pb-6',
					)
					.children(
						h.div
							.class('flex min-w-0 flex-col gap-1')
							.children(
								heading(title),
								h.p
									.class('m-0 text-secondary')
									.children(t(custom ? messages.usingCustom : messages.usingDefaults)),
							),
						custom
							? Button(h, {})
									.class('shrink-0')
									.on('click', Message.Reset({ section }))
									.children(
										RotateClockwiseIcon(h).attr('aria-hidden', 'true'),
										t(messages.resetToDefaults),
									)
							: h.div
									.class('flex shrink-0 items-center gap-2')
									.children(
										Button(h, {})
											.on('click', Message.ClickedAppSettings({ section }))
											.children(
												SettingsIcon(h).attr('aria-hidden', 'true'),
												t(messages.appSettings),
											),
										Button(h, { type: 'colored', color: 'brand' })
											.on('click', Message.Customized({ section }))
											.children(EditIcon(h).attr('aria-hidden', 'true'), t(messages.customize)),
									),
					),
				h.div
					.class('flex flex-col gap-6 transition-opacity', !custom && 'opacity-60')
					.attr('inert', custom ? undefined : '')
					.children(...children),
			)
		}

		const generalTab = () => {
			const groups = AsyncResult.isSuccess(h.queries.groups) ? h.queries.groups.value : undefined
			const hasIcon = instance.iconPath !== null
			const channelDescription = {
				release: messages.releaseDescription,
				beta: messages.betaDescription,
				alpha: messages.alphaDescription,
			}
			return h.div.class('block').children(
				h.div.class('group relative float-end ml-10 w-fit').children(
					h.div.class('flex flex-col gap-1').children(
						h.span.class('text-lg font-semibold text-contrast').children(t(messages.icon)),
						ActionMenu(h, {
							key: 'icon-menu',
							label: t(messages.editIcon),
							open: model.iconMenu,
							onOpenChange: (open) => Message.ToggledIconMenu({ open }),
							options: [
								{
									id: 'select',
									label: t(hasIcon ? messages.replaceIcon : messages.selectIcon),
									icon: UploadIcon,
									onPick: Message.ClickedIcon({ change: 'pick' }),
								},
								{
									id: 'create',
									label: t(
										instance.iconConfig === null ? messages.createIcon : messages.editCreatedIcon,
									),
									icon: PaletteIcon,
									onPick: Message.ToggledIconEditor({ open: true }),
								},
								...(hasIcon
									? [
											{
												id: 'remove',
												label: t(messages.removeIcon),
												icon: TrashIcon,
												onPick: Message.ClickedIcon({ change: 'remove' as const }),
											},
										]
									: []),
							],
							view: ({ button }) =>
								button(
									h.button
										.attrs({ type: 'button', 'aria-label': t(messages.editIcon) })
										.class(
											'group/icon relative m-0 block cursor-pointer appearance-none border-none bg-transparent p-0 transition-transform active:scale-95',
										),
								).children(
									InstanceIcon(h, {
										props: {
											instanceId: instance.id,
											name: instance.name,
											iconPath: instance.iconPath,
											size: '108px',
											noShadow: true,
											class: 'transition-[filter] group-hover/icon:brightness-75',
										},
									}),
									h.span
										.class(
											'absolute top-0 flex h-full w-full items-center justify-center opacity-0 transition-all group-hover/icon:opacity-100',
										)
										.children(
											EditIcon(h)
												.attr('aria-hidden', 'true')
												.class('h-10 w-10 text-white opacity-70'),
										),
								),
						}),
					),
				),
				h.label
					.attr('for', 'instance-name')
					.class('m-0 block text-lg font-semibold text-contrast')
					.children(t(messages.name)),
				h.div.class('flex').children(
					Input(h, {
						key: 'name',
						id: 'instance-name',
						value: draft('name', instance.name),
						autocomplete: 'off',
						maxlength: 80,
						wrapperClass: 'flex-grow',
						onInput: (text) => Message.Typed({ field: 'name', text: String(text ?? '') }),
						input: (input) => input.on('change', Message.Committed({ field: 'name' })),
					}),
				),
				instance.installStage === 'installed' &&
					h.div
						.class('mt-6 flex flex-col gap-2.5')
						.children(
							heading(t(messages.duplicateInstance)),
							Button(h, {})
								.class('w-max')
								.on('click', Message.ClickedDuplicate())
								.children(CopyIcon(h).attr('aria-hidden', 'true'), t(messages.duplicateButton)),
							h.p.class('m-0').children(t(messages.duplicateDescription)),
						),
				h.div.class('mt-6 flex flex-col gap-2.5').children(
					heading(t(messages.updateChannel)),
					Chips(h, {
						items: ReleaseChannel.literals,
						selected: instance.updateChannel,
						capitalize: false,
						neverEmpty: true,
						ariaLabel: t(messages.selectUpdateChannel),
						disabledItems: h.isRunning(EditInstance) ? ReleaseChannel.literals : [],
						formatLabel: (channel) => t(messages[channel]),
						onInput: (channel) =>
							Message.Changed({ update: { updateChannel: channel ?? instance.updateChannel } }),
					}),
					h.p.class('m-0').children(t(channelDescription[instance.updateChannel])),
				),
				h.div.class('mt-6 flex flex-col gap-2.5').children(
					heading(t(messages.groups)),
					groups === undefined || groups.groups.length === 0
						? h.p.class('m-0').children(t(messages.noGroups))
						: h.div.class('flex flex-col gap-2').children(
								groups.groups.map((group) =>
									Checkbox(h, {
										key: `group:${group.id}`,
										value: (groups.memberships[instance.id] ?? []).includes(group.id),
										label: group.name,
										onInput: () => Message.ToggledGroup({ groupId: group.id }),
									}),
								),
							),
				),
				h.div
					.class('mt-6 flex flex-col gap-2.5')
					.children(
						heading(t(messages.deleteInstance)),
						Button(h, { type: 'colored', color: 'red' })
							.class('w-fit')
							.on('click', Message.ClickedDelete())
							.children(TrashIcon(h).attr('aria-hidden', 'true'), t(messages.deleteButton)),
						h.p.class('m-0').children(t(messages.deleteDescription)),
					),
			)
		}

		const installationTab = () => {
			const loaderName = formatLoaderLabel(instance.loader)
			const infoRows: ReadonlyArray<readonly [string, string]> = [
				[t(commonMessages.platformLabel), loaderName],
				[t(commonMessages.gameVersionLabel), instance.gameVersion],
				...(instance.loader !== 'vanilla' && instance.loaderVersion !== null
					? [[t(messages.loaderVersion, { loader: loaderName }), instance.loaderVersion] as const]
					: []),
			]
			const info = h.div
				.class(
					'flex flex-col gap-2.5 rounded-xl border border-solid border-surface-5 bg-surface-3 p-4',
				)
				.children(
					infoRows.map(([label, value]) =>
						h.div
							.key(label)
							.class('flex items-center justify-between')
							.children(
								h.span.class('text-primary').children(label),
								h.span.class('font-semibold text-contrast').children(value),
							),
					),
				)
			const repair =
				instance.loader !== 'vanilla' &&
				h.div.class('flex flex-col gap-2.5').children(
					heading(t(messages.repairInstance)),
					h.div.children(
						Button(h, { disabled: h.isRunning(RepairInstance) })
							.on('click', Message.ClickedRepair())
							.children(
								HammerIcon(h).class('size-5').attr('aria-hidden', 'true'),
								t(
									h.isRunning(RepairInstance)
										? commonMessages.repairingButton
										: commonMessages.repairButton,
								),
							),
					),
					h.span.class('text-primary').children(t(messages.repairDescription)),
				)
			if (instance.link !== null || model.install === null)
				return h.div.class('flex flex-col gap-6').children(
					h.div.class('flex flex-col gap-2.5').children(
						heading(t(commonMessages.installationInfoTitle)),
						info,
						instance.link === null && [
							h.div.class('flex flex-wrap gap-2').children(
								Button(h, {})
									.on(
										'click',
										Message.EditedInstall({
											draft: {
												loader: instance.loader,
												gameVersion: instance.gameVersion,
												loaderVersion: instance.loaderVersion,
												snapshots: false,
											},
										}),
									)
									.children(
										PencilIcon(h).class('size-5').attr('aria-hidden', 'true'),
										t(commonMessages.editButton),
									),
							),
							h.div
								.class('flex items-start gap-2')
								.children(
									CircleAlertIcon(h).class('mt-0.5 size-5 shrink-0 text-orange'),
									h.span.class('text-primary').children(t(messages.editWarning)),
								),
						],
					),
					repair,
				)
			const install = model.install
			const edit = (change: Partial<typeof install>) =>
				Message.EditedInstall({ draft: { ...install, ...change } })
			const loaderGameVersions =
				install.loader === 'vanilla'
					? 'any'
					: AsyncResult.isSuccess(h.queries.loaderGameVersions)
						? new Set(h.queries.loaderGameVersions.value)
						: undefined
			const offered = AsyncResult.isSuccess(h.queries.gameVersions)
				? offeredGameVersions(h.queries.gameVersions.value, loaderGameVersions, install.snapshots)
				: undefined
			const gameVersions =
				offered === undefined || offered.includes(install.gameVersion)
					? (offered ?? [])
					: [install.gameVersion, ...offered]
			const loaderVersions = AsyncResult.isSuccess(h.queries.loaderVersions)
				? h.queries.loaderVersions.value
				: []
			const installLoaderName = formatLoaderLabel(install.loader)
			const changed =
				install.loader !== instance.loader ||
				install.gameVersion !== instance.gameVersion ||
				(install.loader !== 'vanilla' && install.loaderVersion !== instance.loaderVersion)
			const field = <R = never>(label: string, control: View.Content<Message, R>) =>
				h.div
					.class('flex flex-col gap-2.5')
					.children(h.span.class('font-semibold text-contrast').children(label), control)
			return h.div.class('flex flex-col gap-6').children(
				h.div.class('flex flex-col gap-2.5').children(
					heading(t(messages.editInstallation)),
					h.div
						.class('flex flex-col gap-3 rounded-xl border border-solid border-surface-5 p-4')
						.children(
							field(
								t(commonMessages.platformLabel),
								Chips(h, {
									items: newInstanceLoaders,
									selected: install.loader,
									capitalize: false,
									neverEmpty: true,
									formatLabel: formatLoaderLabel,
									onInput: (loader) => edit({ loader: loader ?? 'vanilla', loaderVersion: null }),
								}),
							),
							field(
								t(commonMessages.gameVersionLabel),
								SearchableCombobox(h, {
									key: 'game-version',
									props: {
										options: gameVersions.map((id) => ({ value: id, label: id })),
										value: install.gameVersion,
										placeholder: t(commonMessages.selectVersionPlaceholder),
										searchPlaceholder: t(messages.searchGameVersion),
										emptyLabel: t(commonMessages.loadingLabel),
										footer: {
											label: t(
												install.snapshots
													? commonMessages.hideSnapshotsButton
													: commonMessages.showAllVersionsButton,
											),
											on: install.snapshots,
										},
									},
									onEmit: {
										Selected: ({ value }) => edit({ gameVersion: value, loaderVersion: null }),
										FooterClicked: () => edit({ snapshots: !install.snapshots }),
									},
								}),
							),
							install.loader !== 'vanilla' &&
								field(
									t(messages.loaderVersion, { loader: installLoaderName }),
									SearchableCombobox(h, {
										key: 'loader-version',
										props: {
											options: loaderVersions.map((each) => ({ value: each.id, label: each.id })),
											value:
												loaderVersions.find((each) => each.id === install.loaderVersion)?.id ??
												loaderVersions.find((each) => each.stable)?.id ??
												loaderVersions[0]?.id ??
												null,
											placeholder: t(commonMessages.selectVersionPlaceholder),
											searchPlaceholder: t(commonMessages.searchVersionPlaceholder),
											emptyLabel: t(commonMessages.loadingLabel),
										},
										onEmit: {
											Selected: ({ value }) => edit({ loaderVersion: value }),
											FooterClicked: () => undefined,
										},
									}),
								),
							h.div.class('flex flex-wrap gap-2').children(
								Button(h, {
									type: 'colored',
									color: 'brand',
									disabled: !changed || h.isRunning(EditInstance),
								})
									.on('click', Message.SavedInstall())
									.children(SaveIcon(h).attr('aria-hidden', 'true'), t(commonMessages.saveButton)),
								Button(h, { type: 'outlined' })
									.on('click', Message.EditedInstall({ draft: null }))
									.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							),
						),
				),
				repair,
			)
		}

		const javaTab = () => {
			const systemMemory = AsyncResult.isSuccess(h.queries.systemMemory)
				? h.queries.systemMemory.value
				: 0
			const snaps: Array<number> = []
			for (let point = FIRST_SNAP_POINT_MB; point <= systemMemory; point *= 2) snaps.push(point)
			const memory =
				model.memory ?? instance.memory?.maximum ?? shared?.memory.maximum ?? MIN_MEMORY_MB
			const recommended = AsyncResult.isSuccess(h.queries.recommendedJava)
				? h.queries.recommendedJava.value
				: null
			const defaultJavaPath =
				recommended === null || !AsyncResult.isSuccess(h.queries.javaVersions)
					? ''
					: (h.queries.javaVersions.value.find((java) => java.parsedVersion === recommended)
							?.path ?? '')
			return sourced(
				'java',
				t(messages.javaHeading),
				h.section.class('flex flex-col').children(
					heading(t(messages.memory)),
					h.div.class('pt-3').children(
						systemMemory > 0
							? Slider(h, {
									value: memory,
									min: MIN_MEMORY_MB,
									max: systemMemory,
									step: 64,
									unit: 'MB',
									snapPoints: snaps,
									snapRange: MIN_MEMORY_MB,
									minLabel: `${MIN_MEMORY_MB} MB`,
									maxLabel: `${Number((systemMemory / 1024).toFixed(1))} GB`,
									label: t(messages.memory),
									onInput: (memory) => Message.SlidMemory({ memory }),
									onChange: (maximum) => Message.Changed({ update: { memory: { maximum } } }),
								})
							: h.div
									.attrs({ role: 'status', 'aria-label': t(commonMessages.loadingLabel) })
									.class('h-10 rounded-lg bg-surface-3'),
					),
				),
				h.section.class('flex flex-col').children(
					h.div
						.class('flex flex-col gap-1')
						.children(
							heading(t(messages.javaInstallation)),
							recommended !== null &&
								h.p
									.class('m-0 text-secondary')
									.children(t(messages.recommendedJava, { version: recommended })),
						),
					h.div.class('pt-3').children(
						JavaSelector(h, {
							key: 'java-path',
							props: {
								path: instance.javaPath ?? defaultJavaPath,
								version: null,
								placeholder: t(messages.javaPathPlaceholder),
							},
							onEmit: {
								Selected: ({ java }) => Message.Changed({ update: { javaPath: java.path } }),
								Cleared: () => Message.Changed({ update: { javaPath: null } }),
							},
						}),
					),
				),
				h.section
					.class('flex flex-col')
					.children(
						heading(t(messages.javaArgs)),
						h.div
							.class('pt-3')
							.children(
								draftInput(
									'javaArgs',
									formatArgs(instance.extraLaunchArgs ?? shared?.jvmArgs ?? []),
									{ label: t(messages.javaArgs), placeholder: t(messages.javaArgsPlaceholder) },
								),
							),
					),
				h.section
					.class('flex flex-col')
					.children(
						heading(t(messages.envVars)),
						h.div
							.class('pt-3')
							.children(
								draftInput(
									'envVars',
									formatEnvVars(
										instance.customEnvVars ??
											(shared?.envVars ?? []).map(([name, value]) => ({ name, value })),
									),
									{ label: t(messages.envVars), placeholder: t(messages.envVarsPlaceholder) },
								),
							),
					),
			)
		}

		const windowTab = () => {
			const fullscreen = instance.forceFullscreen ?? client?.forceFullscreen ?? false
			const size = instance.gameResolution ?? client?.gameResolution ?? { width: 854, height: 480 }
			const row = <R = never>(
				title: string,
				description: string,
				control: View.Content<Message, R>,
			) =>
				h.div
					.class('flex items-center justify-between gap-4')
					.children(
						h.div
							.class('flex flex-col gap-1')
							.children(heading(title), h.p.class('m-0').children(description)),
						control,
					)
			const sizeInput = (field: 'width' | 'height', label: string, placeholder: string) =>
				Input(h, {
					key: field,
					id: field,
					type: 'number',
					value: draft(field, String(size[field])),
					placeholder,
					autocomplete: 'off',
					disabled: fullscreen,
					inputAttrs: { 'aria-label': label },
					onInput: (text) => Message.Typed({ field, text: String(text ?? '') }),
					input: (input) => input.on('change', Message.Committed({ field })),
				})
			return sourced(
				'window',
				t(messages.windowHeading),
				row(
					t(messages.fullscreen),
					t(messages.fullscreenDescription),
					Toggle(h, {
						key: 'fullscreen',
						id: 'fullscreen',
						value: fullscreen,
						label: t(messages.fullscreen),
						onInput: (forceFullscreen) => Message.Changed({ update: { forceFullscreen } }),
					}),
				),
				row(
					t(messages.width),
					t(messages.widthDescription),
					sizeInput('width', t(messages.width), t(messages.enterWidth)),
				),
				row(
					t(messages.height),
					t(messages.heightDescription),
					sizeInput('height', t(messages.height), t(messages.enterHeight)),
				),
			)
		}

		const hooksTab = () => {
			const hook = (
				field: 'preLaunch' | 'wrapper' | 'postExit',
				title: string,
				placeholder: string,
				description: string,
			) =>
				h.section.class('flex flex-col gap-2.5').children(
					heading(title),
					draftInput(field, instance.hooks[field] ?? shared?.hooks[field] ?? '', {
						label: title,
						placeholder,
					}),
					h.p.class('m-0').children(description),
				)
			return h.div
				.class('flex flex-col gap-6')
				.children(
					sourced(
						'hooks',
						t(messages.hooksHeading),
						hook(
							'preLaunch',
							t(messages.preLaunch),
							t(messages.preLaunchEnter),
							t(messages.preLaunchDescription),
						),
						hook(
							'wrapper',
							t(messages.wrapper),
							t(messages.wrapperEnter),
							t(messages.wrapperDescription),
						),
						hook(
							'postExit',
							t(messages.postExit),
							t(messages.postExitEnter),
							t(messages.postExitDescription),
						),
					),
					h.div.children(
						h.div.class('m-0').children(t(messages.hookVariables)),
						h.ul
							.class('m-0 mt-2')
							.children(
								[
									messages.instName,
									messages.instId,
									messages.instDir,
									messages.instMcDir,
									messages.instJava,
									messages.instJavaArgs,
								].map((message) => h.li.key(message.id).children(t(message))),
							),
					),
				)
		}

		const sandboxTab = () => {
			const defaults = client?.sandbox
			if (defaults === undefined) return sourced('sandbox', t(messages.sandboxHeading))
			const overrides = instance.sandbox
			return sourced(
				'sandbox',
				t(messages.sandboxHeading),
				SandboxSettingsForm(h, {
					key: 'sandbox-form',
					props: {
						settings: {
							mode: overrides.mode ?? defaults.mode,
							allowNetwork: overrides.allowNetwork ?? defaults.allowNetwork,
							allowDownloads: overrides.allowDownloads ?? defaults.allowDownloads,
							allowDocuments: overrides.allowDocuments ?? defaults.allowDocuments,
							extraPaths: overrides.extraPaths ?? defaults.extraPaths,
						},
						instance: true,
					},
					onEmit: { Changed: ({ settings }) => Message.Changed({ update: { sandbox: settings } }) },
				}),
			)
		}

		const tabs = sidebarTabs(intl)
		const content =
			model.tab === 'general'
				? generalTab()
				: model.tab === 'installation'
					? installationTab()
					: model.tab === 'sandbox'
						? sandboxTab()
						: model.tab === 'java'
							? javaTab()
							: model.tab === 'window'
								? windowTab()
								: hooksTab()
		return h.div.class('contents').children(
			TabbedModal(h, {
				props: {
					open: h.props.open,
					header: t(messages.header),
					tabs,
					selected: model.tab,
					hasBreadcrumb: true,
				},
				onEmit: {
					Hide: () => Message.RequestedHide(),
					AfterHide: () => undefined,
					Selected: ({ value }) => Message.PickedTab({ tab: value }),
				},
				slots: {
					breadcrumb: [
						InstanceIcon(h, {
							props: {
								instanceId: instance.id,
								name: instance.name,
								iconPath: instance.iconPath,
								size: '24px',
							},
						}),
						h.span.class('truncate').children(instance.name),
					],
					content,
				},
			}),
			IconEditorModal(h, {
				props: {
					open: model.iconEditor,
					config: instance.iconConfig,
					recents: AsyncResult.isSuccess(h.queries.recentIcons) ? h.queries.recentIcons.value : [],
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

/** The sidebar: the instance's own sections, then the game's. */
const sidebarTabs = (intl: VIntl): ReadonlyArray<TabbedModalTab> => {
	const t = intl.formatMessage
	const instance = t(messages.instanceCategory)
	const game = t(messages.gameCategory)
	return [
		{ value: 'general', label: t(messages.general), icon: InfoIcon, category: instance },
		{
			value: 'installation',
			label: t(messages.installation),
			icon: WrenchIcon,
			category: instance,
		},
		{
			value: 'sandbox',
			label: t(messages.sandbox),
			icon: ShieldIcon,
			category: game,
			badge: t(commonMessages.beta),
		},
		{ value: 'java', label: t(messages.java), icon: CoffeeIcon, category: game },
		{ value: 'window', label: t(messages.window), icon: WindowIcon, category: game },
		{ value: 'hooks', label: t(messages.hooks), icon: CodeIcon, category: game },
	]
}

export const InstanceSettingsModal = InstanceSettingsModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceGroups.layer,
			WatchClientSettings.layer,
			WatchSharedSettings.layer,
			SystemMemory.layer,
			RecommendedJava.layer,
			JavaVersions.layer,
			GameVersions.layer,
			LoaderGameVersions.layer,
			LoaderVersions.layer,
			SetInstanceGroups.layer,
			ChangeInstanceIcon.layer,
			RecentIcons.layer,
			SaveEditedIcon.layer,
			RepairInstance.layer,
			EditInstance.layer,
		),
	),
)
