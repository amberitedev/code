import { WatchClientSettings, WatchSharedSettings } from '@amberite/client-runtime/queries/desktop'
import {
	IconConfig,
	Instance,
	InstanceUpdate,
	type JavaVersion,
	ReleaseChannel,
} from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconEditorModal } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { InstanceIconPicker } from '@amberite/ui/components/base/InstanceIconPicker'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { TabbedModal, type TabbedModalTab } from '@amberite/ui/components/modal/TabbedModal'
import {
	SettingsFieldRow,
	SettingsToggleRow,
} from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BugIcon from '@modrinth/assets/icons/bug.svg?view'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CoffeeIcon from '@modrinth/assets/icons/coffee.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import RotateClockwiseIcon from '@modrinth/assets/icons/rotate-clockwise.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import ShieldIcon from '@modrinth/assets/icons/shield.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import WindowIcon from '@modrinth/assets/icons/window.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { JavaVersions, RecommendedJava, windowless } from '../../java/java.ts'
import { JavaSelector } from '../../java/JavaSelector.ts'
import { memoryAmount, MemorySlider } from '../../java/memory-slider.ts'
import { SettingsTab } from '../../settings/message.ts'
import { InstanceTroubleshooting } from '../../troubleshooting/InstanceTroubleshooting.ts'
import { troubleshootingMessages } from '../../troubleshooting/messages.ts'
import { ChangeInstanceIcon, EditInstance } from '../commands.ts'
import { RandomizeInstanceIcon, RecentIcons, SaveEditedIcon } from '../icons.ts'
import {
	appValues,
	CustomSection,
	customizes,
	customValues,
	DraftField,
	draftUpdates,
	formatArgs,
	formatEnvVars,
	resetSection,
	SettingsSection,
} from '../instanceSettings.ts'
import { InstanceInstallation } from './InstanceInstallation.ts'
import { InstanceSharingSettings } from './InstanceSharingSettings.ts'
import { SandboxSettingsForm } from './SandboxSettingsForm.ts'

const messages = defineMessages({
	header: { id: 'instance.settings.title', defaultMessage: 'Settings' },
	instanceCategory: { id: 'instance.settings.sidebar.label.instance', defaultMessage: 'Instance' },
	gameCategory: { id: 'instance.settings.sidebar.label.game', defaultMessage: 'Game' },
	general: { id: 'instance.settings.tabs.general', defaultMessage: 'General' },
	installation: { id: 'instance.settings.tabs.installation', defaultMessage: 'Installation' },
	sharing: { id: 'instance.settings.tabs.sharing', defaultMessage: 'Sharing' },
	sandbox: { id: 'instance.settings.tabs.sandbox', defaultMessage: 'Sandboxing' },
	java: { id: 'instance.settings.tabs.java.label', defaultMessage: 'Java and memory' },
	window: { id: 'instance.settings.tabs.window.label', defaultMessage: 'Window' },
	hooks: { id: 'instance.settings.tabs.hooks.label', defaultMessage: 'Launch hooks' },
	name: { id: 'instance.settings.tabs.general.name', defaultMessage: 'Name' },
	duplicateInstance: {
		id: 'instance.settings.tabs.general.duplicate-instance',
		defaultMessage: 'Duplicate',
	},
	duplicateDescription: {
		id: 'instance.settings.tabs.general.duplicate-instance.description',
		defaultMessage: 'Creates a copy of this instance, including worlds, configs, mods, etc.',
	},
	duplicateButton: {
		id: 'instance.settings.tabs.general.duplicate-button',
		defaultMessage: 'Duplicate',
	},
	duplicateLocked: {
		id: 'instance.settings.tabs.general.duplicate-button.tooltip.locked',
		defaultMessage: 'Locked instances cannot be duplicated.',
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
	deleting: {
		id: 'instance.settings.tabs.general.deleting.button',
		defaultMessage: 'Deleting...',
	},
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

/** The App settings tab that holds the defaults a section follows. */
const appSettingsTab = {
	sandbox: 'sandbox',
	java: 'launch',
	window: 'launch',
	hooks: 'launch',
} as const satisfies Record<CustomSection, SettingsTab>

const Message = UiSchema.TaggedEnum({
	PickedTab: { tab: Schema.String },
	Changed: { update: InstanceUpdate },
	Typed: { field: DraftField, text: Schema.String },
	/** Typing rested, or the field was left. */
	Rested: {},
	Left: { field: DraftField },
	SlidMemory: { memory: Schema.Number },
	Customized: { section: CustomSection },
	Reset: { section: CustomSection },
	ClickedAppSettings: { section: CustomSection },
	ClickedRandomizeIcon: {},
	ClickedIcon: { change: Schema.Literals(['pick', 'remove']) },
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClickedDuplicate: {},
	ClickedDelete: {},
	Done: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})
type Message = typeof Message.Type

const InstanceSettingsModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/** Duplicate and delete are the instance page's, which confirms a delete. */
	Duplicate: {},
	Delete: {},
	/** Close, then open the App settings on the tab a section follows. */
	OpenAppSettings: { tab: SettingsTab },
})

/** The path of the Java the App runs the instance on, or empty when it has none yet. */
const defaultJava = ({
	recommendedJava,
	javaVersions,
}: {
	readonly recommendedJava: AsyncResult.AsyncResult<number, unknown>
	readonly javaVersions: AsyncResult.AsyncResult<ReadonlyArray<JavaVersion>, unknown>
}) =>
	AsyncResult.isSuccess(recommendedJava) && AsyncResult.isSuccess(javaVersions)
		? (javaVersions.value.find((java) => java.parsedVersion === recommendedJava.value)?.path ?? '')
		: ''

/** Only its owner manages a share, and a locked instance's is out of reach. */
const managesShare = ({ sharedInstance, quarantined }: Instance) =>
	sharedInstance?.role === 'owner' && !quarantined

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: (error: { readonly reason: string }) => Message.Failed({ reason: error.reason }),
})

const isCustomSection = Schema.is(CustomSection)

/**
 * The instance's own settings, as the old App's tabbed modal: its name, icon and update channel,
 * its installation, and the sandbox, Java, window and launch hook settings that follow the App's
 * until a section is customized. Every change saves at once, and typed text once typing rests.
 */
export const InstanceSettingsModalNoDeps = Html.component({
	name: 'InstanceSettingsModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		instance: Instance,
		/** The section it starts on, the first unless given. */
		section: Schema.optional(SettingsSection),
		/** An instance is being deleted. */
		deleting: Schema.Boolean,
	}),
	model: Schema.Struct({
		tab: SettingsSection,
		/** Typed text by field, kept until the field is left. */
		drafts: Schema.Record(Schema.String, Schema.String),
		/** The drafts typed since their last save. */
		unsaved: Schema.Array(DraftField),
		/** Memory while the slider drags, saved once it rests. */
		memory: Schema.NullOr(Schema.Number),
		/** Sections switched to custom, which may set no value of their own. */
		customized: Schema.Array(CustomSection),
		/** The values a reset section had, by section. */
		lastCustom: Schema.Record(Schema.String, InstanceUpdate),
		iconEditor: Schema.Boolean,
	}),
	message: Message,
	events: InstanceSettingsModalEvents,
	reads: { intl: I18n },
	queries: {
		client: { query: WatchClientSettings, args: () => ({}) },
		shared: { query: WatchSharedSettings, args: () => ({}) },
		recommendedJava: {
			query: RecommendedJava,
			args: ({ props }) => ({ instanceId: props.instance.id }),
		},
		javaVersions: { query: JavaVersions, args: () => ({}) },
		recentIcons: { query: RecentIcons, args: ({ model }) => (model.iconEditor ? {} : undefined) },
	},
}).make({
	init: ($) => ({
		tab: $.props.section ?? 'general',
		drafts: {},
		unsaved: [],
		memory: null,
		customized: [],
		lastCustom: {},
		iconEditor: false,
	}),
	subscriptions: ({ model: { drafts, unsaved } }) => {
		const resting = unsaved.filter((field) => field !== 'name')
		return [
			Subscription.make(
				'typing',
				resting.map((field) => `${field}:${drafts[field] ?? ''}`).join('\n'),
				(typed) =>
					typed === ''
						? Stream.empty
						: Stream.fromEffect(Effect.as(Effect.sleep('500 millis'), Message.Rested())),
			),
		]
	},
	update: ($, message) => {
		const { instance } = $.props
		const { drafts, unsaved } = $.model
		const edit = (update: InstanceUpdate) =>
			Object.keys(update).length === 0
				? []
				: [EditInstance.make({ instanceId: instance.id, update }).pipe(done)]
		const typed = (fields: ReadonlyArray<DraftField>) =>
			draftUpdates(
				Object.fromEntries(fields.map((field) => [field, drafts[field] ?? ''])),
				instance,
				AsyncResult.isSuccess($.queries.client)
					? $.queries.client.value.gameResolution
					: { width: 854, height: 480 },
			)
		/** Saves what is still typed, for when its fields go away. */
		const flush = () => $.evolve({ drafts: {}, unsaved: [] }).run(...edit(typed(unsaved)))
		return Message.match(message, {
			PickedTab: ({ tab }) =>
				isSection(tab)
					? $.evolve({ tab, drafts: {}, unsaved: [] }).run(...edit(typed(unsaved)))
					: $.model,
			Changed: ({ update }) => $.run(...edit(update)),
			Typed: ({ field, text }) =>
				$.evolve({
					drafts: { ...drafts, [field]: text },
					unsaved: [...unsaved.filter((each) => each !== field), field],
				}),
			Rested: () =>
				$.evolve({ unsaved: unsaved.filter((field) => field === 'name') }).run(
					...edit(typed(unsaved.filter((field) => field !== 'name'))),
				),
			Left: ({ field }) => {
				const { [field]: _, ...rest } = drafts
				return $.evolve({
					drafts: rest,
					unsaved: unsaved.filter((each) => each !== field),
				}).run(...(unsaved.includes(field) ? edit(typed([field])) : []))
			},
			SlidMemory: ({ memory }) => $.evolve({ memory }),
			Customized: ({ section }) => {
				const { client, shared } = $.queries
				if (!AsyncResult.isSuccess(client) || !AsyncResult.isSuccess(shared)) return $.model
				return $.evolve({
					customized: [...$.model.customized.filter((each) => each !== section), section],
				}).run(
					...edit(
						$.model.lastCustom[section] ??
							appValues(section, {
								client: client.value,
								shared: shared.value,
								javaPath: windowless(defaultJava($.queries)) || null,
							}),
					),
				)
			},
			Reset: ({ section }) => {
				const saved = typed(unsaved)
				const current = { ...instance, ...saved, link: instance.link }
				return $.evolve({
					customized: $.model.customized.filter((each) => each !== section),
					...(customizes(current, section)
						? {
								lastCustom: { ...$.model.lastCustom, [section]: customValues(current, section) },
							}
						: {}),
					...(section === 'java' ? { memory: null } : {}),
					drafts: {},
					unsaved: [],
				}).run(...edit({ ...saved, ...resetSection(section) }))
			},
			ClickedAppSettings: ({ section }) =>
				flush().emit(InstanceSettingsModalEvents.OpenAppSettings({ tab: appSettingsTab[section] })),
			ClickedRandomizeIcon: () =>
				$.run(
					RandomizeInstanceIcon.make({
						instanceId: instance.id,
						current: instance.iconConfig,
					}).pipe(done),
				),
			ClickedIcon: ({ change }) =>
				$.run(ChangeInstanceIcon.make({ instanceId: instance.id, change }).pipe(done)),
			ToggledIconEditor: ({ open }) => $.evolve({ iconEditor: open }),
			SavedIcon: ({ config, symbolAsset }) =>
				$.run(
					SaveEditedIcon.make({ instanceId: instance.id, config, symbolAsset }).pipe(
						Command.match({
							onSuccess: () => Message.ToggledIconEditor({ open: false }),
							onFailure: (error) => Message.Failed({ reason: error.reason }),
						}),
					),
				),
			ClickedDuplicate: () => $.emit(InstanceSettingsModalEvents.Duplicate()),
			ClickedDelete: () => $.emit(InstanceSettingsModalEvents.Delete()),
			Done: () => $.evolve({ memory: null }),
			Failed: ({ reason }) =>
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
			RequestedHide: () => flush().emit(InstanceSettingsModalEvents.Closed()),
		})
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const instance = h.props.instance
		const client = AsyncResult.isSuccess(h.queries.client) ? h.queries.client.value : undefined
		const shared = AsyncResult.isSuccess(h.queries.shared) ? h.queries.shared.value : undefined
		const draft = (field: DraftField, saved: string) => model.drafts[field] ?? saved
		/** An input that saves its text once typing rests. */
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
				input: (input) => input.on('blur', Message.Left({ field })),
			})
		const heading = (text: string) =>
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(text)

		const isCustom = (section: CustomSection) =>
			customizes(instance, section) || model.customized.includes(section)
		/**
		 * The line over a section that follows the App: where its values come from, a way to the App
		 * settings and to customize, or back to the defaults.
		 */
		const sourceHeader = (section: CustomSection, title: string) => {
			const custom = isCustom(section)
			return h.div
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
						? Button(h)
								.class('shrink-0')
								.on('click', Message.Reset({ section }))
								.children(
									RotateClockwiseIcon(h).attr('aria-hidden', 'true'),
									t(messages.resetToDefaults),
								)
						: h.div
								.class('flex shrink-0 items-center gap-2')
								.children(
									Button(h)
										.on('click', Message.ClickedAppSettings({ section }))
										.children(SettingsIcon(h).attr('aria-hidden', 'true'), t(messages.appSettings)),
									Button(h, { type: 'colored', color: 'brand' })
										.on('click', Message.Customized({ section }))
										.children(EditIcon(h).attr('aria-hidden', 'true'), t(messages.customize)),
								),
				)
		}
		/** While a section follows the App, its fields show the App's values and take no input. */
		const sourced = <R = never>(
			section: CustomSection,
			title: string,
			...children: ReadonlyArray<View.Content<Message, R>>
		) => {
			const custom = isCustom(section)
			return h.div.class('flex flex-col gap-6').children(
				sourceHeader(section, title),
				h.div
					.class(
						'flex flex-col transition-opacity',
						section === 'java' ? 'gap-4' : 'gap-6',
						!custom && 'opacity-60',
					)
					.attr('inert', custom ? undefined : '')
					.children(...children),
			)
		}

		const generalTab = () => {
			const channelDescription = {
				release: messages.releaseDescription,
				beta: messages.betaDescription,
				alpha: messages.alphaDescription,
			}
			return h.div.class('block').children(
				h.div.class('float-end ml-10 w-fit').children(
					InstanceIconPicker(h, {
						intl,
						picture: InstanceIcon(h, {
							props: {
								instanceId: instance.id,
								name: instance.name,
								iconPath: instance.iconPath,
								size: '100%',
								noShadow: true,
							},
						}),
						randomizing: h.isRunning(RandomizeInstanceIcon),
						onUpload: Message.ClickedIcon({ change: 'pick' }),
						onRemove:
							instance.iconPath === null ? undefined : Message.ClickedIcon({ change: 'remove' }),
						onRandomize: Message.ClickedRandomizeIcon(),
						onCustomize: Message.ToggledIconEditor({ open: true }),
					}),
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
						wrapperClass: 'w-full max-w-md',
						onInput: (text) => Message.Typed({ field: 'name', text: String(text ?? '') }),
						input: (input) => input.on('blur', Message.Left({ field: 'name' })),
					}),
				),
				instance.installStage === 'installed' &&
					h.div.class('mt-6 flex flex-col gap-2.5').children(
						heading(t(messages.duplicateInstance)),
						HoverTip(h, {
							key: 'duplicate',
							text: instance.quarantined ? t(messages.duplicateLocked) : undefined,
							labelled: false,
							class: 'w-max',
							trigger: Button(h, { disabled: instance.quarantined })
								.class('w-max')
								.on('click', Message.ClickedDuplicate())
								.children(CopyIcon(h).attr('aria-hidden', 'true'), t(messages.duplicateButton)),
						}),
						h.p.class('m-0').children(t(messages.duplicateDescription)),
					),
				h.div.class('mt-6 flex flex-col gap-2.5').children(
					heading(t(messages.updateChannel)),
					SegmentedControl(h, {
						label: t(messages.selectUpdateChannel),
						items: ReleaseChannel.literals.map((channel) => ({
							value: channel,
							label: t(messages[channel]),
						})),
						value: instance.updateChannel,
						disabled: h.isRunning(EditInstance),
						onSelect: (updateChannel) => Message.Changed({ update: { updateChannel } }),
					}),
					h.p.class('m-0').children(t(channelDescription[instance.updateChannel])),
				),
				h.div.class('mt-6 flex flex-col gap-2.5').children(
					heading(t(messages.deleteInstance)),
					Button(h, { type: 'colored', color: 'red', disabled: h.props.deleting })
						.class('w-fit')
						.on('click', Message.ClickedDelete())
						.children(
							TrashIcon(h).attr('aria-hidden', 'true'),
							t(h.props.deleting ? messages.deleting : messages.deleteButton),
						),
					h.p.class('m-0').children(t(messages.deleteDescription)),
				),
			)
		}

		const javaTab = () => {
			// The old Java tab puts each control 12px under its heading, not the settings rows' 10px.
			const javaSection = <R = never>(
				title: string,
				control: View.Content<Message, R>,
				beside: View.Content<Message> | false = false,
			) =>
				h.section
					.class('flex flex-col')
					.children(
						h.div
							.class('flex items-baseline justify-between gap-4')
							.children(heading(title), beside),
						h.div.class('pt-3').children(control),
					)
			const memory = model.memory ?? instance.memory?.maximum ?? shared?.memory.maximum ?? 512
			const recommended = AsyncResult.isSuccess(h.queries.recommendedJava)
				? h.queries.recommendedJava.value
				: null
			return sourced(
				'java',
				t(messages.javaHeading),
				javaSection(
					t(messages.memory),
					MemorySlider(h, {
						key: 'memory',
						props: { value: memory, label: t(messages.memory) },
						onEmit: {
							Slid: ({ value }) => Message.SlidMemory({ memory: value }),
							Rested: ({ value }) => Message.Changed({ update: { memory: { maximum: value } } }),
						},
					}),
					memoryAmount(h, memory),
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
					h.div.class('card-surface mt-3 border-surface-5 p-4 shadow-none').children(
						JavaSelector(h, {
							key: 'java-path',
							props: {
								path: instance.javaPath ?? defaultJava(h.queries),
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
				javaSection(
					t(messages.javaArgs),
					draftInput('javaArgs', formatArgs(instance.extraLaunchArgs ?? shared?.jvmArgs ?? []), {
						label: t(messages.javaArgs),
						placeholder: t(messages.javaArgsPlaceholder),
					}),
				),
				javaSection(
					t(messages.envVars),
					draftInput(
						'envVars',
						formatEnvVars(
							instance.customEnvVars ??
								(shared?.envVars ?? []).map(([name, value]) => ({ name, value })),
						),
						{ label: t(messages.envVars), placeholder: t(messages.envVarsPlaceholder) },
					),
				),
			)
		}

		const windowTab = () => {
			const fullscreen = instance.forceFullscreen ?? client?.forceFullscreen ?? false
			const size = instance.gameResolution ?? client?.gameResolution ?? { width: 854, height: 480 }
			const sizeRow = (
				field: 'width' | 'height',
				title: string,
				description: string,
				placeholder: string,
			) =>
				h.div.class('flex items-center justify-between gap-4').children(
					h.div
						.class('flex flex-col gap-1')
						.children(heading(title), h.p.class('m-0').children(description)),
					Input(h, {
						key: field,
						id: field,
						type: 'number',
						value: draft(field, String(size[field])),
						placeholder,
						autocomplete: 'off',
						disabled: fullscreen,
						inputAttrs: { 'aria-label': title },
						onInput: (text) => Message.Typed({ field, text: String(text ?? '') }),
						input: (input) => input.on('blur', Message.Left({ field })),
					}),
				)
			return sourced(
				'window',
				t(messages.windowHeading),
				SettingsToggleRow(h, {
					id: 'fullscreen',
					heading: 'h2',
					title: t(messages.fullscreen),
					description: t(messages.fullscreenDescription),
					value: fullscreen,
					onInput: (forceFullscreen) => Message.Changed({ update: { forceFullscreen } }),
				}),
				sizeRow('width', t(messages.width), t(messages.widthDescription), t(messages.enterWidth)),
				sizeRow(
					'height',
					t(messages.height),
					t(messages.heightDescription),
					t(messages.enterHeight),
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
				SettingsFieldRow(h, {
					tight: false,
					title,
					description,
					control: draftInput(field, instance.hooks[field] ?? shared?.hooks[field] ?? '', {
						label: title,
						placeholder,
					}),
				})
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
			const overrides = instance.sandbox
			return h.div.class('flex flex-col gap-6').children(
				sourceHeader('sandbox', t(messages.sandboxHeading)),
				defaults !== undefined &&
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
							disabled: !isCustom('sandbox'),
						},
						onEmit: {
							Changed: ({ settings }) => Message.Changed({ update: { sandbox: settings } }),
						},
					}),
			)
		}

		const tabs = sidebarTabs(intl, managesShare(instance))
		const tab = tabs.some(({ value }) => value === model.tab) ? model.tab : 'general'
		const { client: clientLoad, shared: sharedLoad, javaVersions, recommendedJava } = h.queries
		const loading =
			isCustomSection(tab) &&
			(AsyncResult.isInitial(clientLoad) ||
				AsyncResult.isInitial(sharedLoad) ||
				(tab === 'java' &&
					(AsyncResult.isInitial(javaVersions) || AsyncResult.isInitial(recommendedJava))))
		const content = loading
			? h.div.class('py-2').children(LoadingIndicator(h))
			: tab === 'general'
				? generalTab()
				: tab === 'installation'
					? InstanceInstallation(h, {
							key: 'installation',
							props: { instance },
							onEmit: { Started: () => Message.RequestedHide() },
						})
					: tab === 'sharing'
						? InstanceSharingSettings(h, { key: 'sharing', props: { instance } })
						: tab === 'troubleshooting'
							? InstanceTroubleshooting(h, {
									key: 'troubleshooting',
									props: {
										instance: { id: instance.id, name: instance.name, iconPath: instance.iconPath },
									},
								})
							: tab === 'sandbox'
								? sandboxTab()
								: tab === 'java'
									? javaTab()
									: tab === 'window'
										? windowTab()
										: hooksTab()
		return h.div.class('contents').children(
			TabbedModal(h, {
				props: {
					open: h.props.open,
					header: t(messages.header),
					tabs,
					selected: tab,
					hasBreadcrumb: true,
					opensOnPage: h.props.section !== undefined,
				},
				onEmit: {
					Hide: () => Message.RequestedHide(),
					AfterHide: () => undefined,
					Selected: ({ value }) => Message.PickedTab({ tab: value }),
				},
				slots: {
					breadcrumb: h.span.class('truncate').children(instance.name),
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
const sidebarTabs = (intl: VIntl, sharing: boolean): ReadonlyArray<TabbedModalTab> => {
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
		...(sharing
			? [{ value: 'sharing', label: t(messages.sharing), icon: UsersIcon, category: instance }]
			: []),
		{
			value: 'troubleshooting',
			label: t(troubleshootingMessages.tabTitle),
			icon: BugIcon,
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
			WatchClientSettings.layer,
			WatchSharedSettings.layer,
			RecommendedJava.layer,
			JavaVersions.layer,
			ChangeInstanceIcon.layer,
			RecentIcons.layer,
			RandomizeInstanceIcon.layer,
			SaveEditedIcon.layer,
			EditInstance.layer,
		),
	),
)
