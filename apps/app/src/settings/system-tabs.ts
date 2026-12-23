import type { AppDirectory } from '@amberite/contracts/host'
import type { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Slider } from '@amberite/ui/components/base/Slider'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import {
	SettingsFieldRow,
	SettingsSection,
	SettingsToggleRow,
} from '@amberite/ui/layouts/shared/settings/SettingsRows'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { JavaInstallations } from '../java/JavaInstallations.ts'
import { memorySlider } from '../java/memory-slider.ts'
import { ContentStorage } from './ContentStorage.ts'
import { type Draft, SettingsMessage, type SlidingValues } from './message.ts'

export interface SystemContext {
	readonly intl: VIntl
	readonly client: ClientSettings
	readonly shared: SharedSettings
	readonly drafts: { readonly [Field in Draft]?: string | undefined }
	readonly sliding: SlidingValues
	/** This computer's memory in KiB, once it is known. */
	readonly systemMemory: number | undefined
	/** The platform's name for its file manager, such as File Explorer. */
	readonly platform: 'windows' | 'macos' | 'linux' | undefined
}

const setClient = (client: ClientSettings, patch: Partial<ClientSettings>) =>
	SettingsMessage.ChangedClient({ settings: { ...client, ...patch } })

const setShared = (shared: SharedSettings, patch: Partial<SharedSettings>) =>
	SettingsMessage.ChangedShared({ settings: { ...shared, ...patch } })

/** A whole number from a number field; `undefined` while it is empty. */
const whole = (value: string | number | undefined) =>
	typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined

const privacyMessages = defineMessages({
	telemetry: { id: 'app.settings.privacy.telemetry.title', defaultMessage: 'Telemetry' },
	enableTelemetry: {
		id: 'app.settings.privacy.telemetry.enable.title',
		defaultMessage: 'Enable telemetry',
	},
	telemetryDescription: {
		id: 'app.settings.privacy.telemetry.description',
		defaultMessage:
			'Amberite sends anonymous usage data and crash reports to help improve the App. Turn this off to stop sending both.',
	},
	discord: {
		id: 'app.settings.privacy.discord-rich-presence.title',
		defaultMessage: 'Discord Rich Presence',
	},
	discordDescription: {
		id: 'app.settings.privacy.discord-rich-presence.description',
		defaultMessage:
			'Show Amberite as your current activity on Discord. This does not affect Rich Presence added to instances by mods. Requires an app restart.',
	},
})

export const PrivacyTab = (h: Html.H<SettingsMessage>, { intl, client }: SystemContext) =>
	h.div.children(
		SettingsToggleRow(h, {
			id: 'discord-rpc',
			heading: 'h2',
			title: intl.formatMessage(privacyMessages.discord),
			description: intl.formatMessage(privacyMessages.discordDescription),
			value: client.discordRpc,
			onInput: (discordRpc) => setClient(client, { discordRpc }),
		}),
		SettingsSection(h, {
			title: intl.formatMessage(privacyMessages.telemetry),
			children: SettingsToggleRow(h, {
				id: 'telemetry',
				title: intl.formatMessage(privacyMessages.enableTelemetry),
				description: intl.formatMessage(privacyMessages.telemetryDescription),
				value: client.telemetry,
				onInput: (telemetry) => setClient(client, { telemetry }),
			}),
		}),
	)

const javaMessages = defineMessages({
	javaInstallations: {
		id: 'app.settings.tabs.java-installations',
		defaultMessage: 'Java installations',
	},
	memory: {
		id: 'app.settings.default-instance-options.memory-allocation.title',
		defaultMessage: 'Memory allocation',
	},
	memoryDescription: {
		id: 'app.settings.default-instance-options.memory-allocation.description',
		defaultMessage: 'Maximum memory available to each instance.',
	},
	javaArguments: {
		id: 'app.settings.default-instance-options.java-arguments.title',
		defaultMessage: 'Java arguments',
	},
	javaArgumentsPlaceholder: {
		id: 'app.settings.default-instance-options.java-arguments.placeholder',
		defaultMessage: 'Enter Java arguments...',
	},
	javaArgumentsDescription: {
		id: 'app.settings.default-instance-options.java-arguments.description',
		defaultMessage: 'Arguments passed to Java when launching an instance.',
	},
	environmentVariables: {
		id: 'app.settings.default-instance-options.environment-variables.title',
		defaultMessage: 'Environment variables',
	},
	environmentVariablesPlaceholder: {
		id: 'app.settings.default-instance-options.environment-variables.placeholder',
		defaultMessage: 'Enter environment variables...',
	},
	environmentVariablesDescription: {
		id: 'app.settings.default-instance-options.environment-variables.description',
		defaultMessage: 'Environment variables set when launching an instance.',
	},
})

/** Java arguments as one line, split on whitespace. */
const formatArgs = (args: ReadonlyArray<string>) => args.join(' ')
export const parseArgs = (text: string) => text.split(/\s+/).filter((arg) => arg !== '')

/** Environment variables as `KEY=value` pairs on one line. */
const formatEnvVars = (vars: ReadonlyArray<readonly [string, string]>) =>
	vars.map(([key, value]) => `${key}=${value}`).join(' ')
export const parseEnvVars = (text: string) =>
	parseArgs(text).flatMap((pair): Array<readonly [string, string]> => {
		const at = pair.indexOf('=')
		return at > 0 ? [[pair.slice(0, at), pair.slice(at + 1)]] : []
	})

const draftInput = (
	h: Html.H<SettingsMessage>,
	{
		field,
		id,
		label,
		placeholder,
		text,
	}: {
		readonly field: Draft
		readonly id: string
		readonly label: string
		readonly placeholder: string
		readonly text: string
	},
) =>
	Input(h, {
		id,
		value: text,
		placeholder,
		autocomplete: 'off',
		wrapperClass: 'w-full',
		inputAttrs: { 'aria-label': label },
		onInput: (value) => SettingsMessage.Typed({ field, value: String(value ?? '') }),
		input: (input) => input.on('change', SettingsMessage.Committed({ field })),
	})

export const JavaAndMemoryTab = (
	h: Html.H<SettingsMessage>,
	{ intl, shared, drafts, sliding, systemMemory }: SystemContext,
) => {
	const m = javaMessages
	return h.div.class('flex flex-col gap-6').children(
		h.section
			.class('flex flex-col gap-4')
			.children(
				h.h2
					.class('m-0 text-xl font-semibold text-contrast')
					.children(intl.formatMessage(m.javaInstallations)),
				JavaInstallations(h, {}),
			),
		h.div
			.class('flex flex-col gap-6 border-0 border-t border-solid border-surface-5 pt-6')
			.children(
				h.div.class('flex flex-col gap-2.5').children(
					h.h2
						.class('m-0 text-lg font-semibold text-contrast')
						.children(intl.formatMessage(m.memory)),
					systemMemory === undefined
						? h.div
								.attrs({
									role: 'status',
									'aria-label': intl.formatMessage(commonMessages.loadingLabel),
								})
								.class('h-10 rounded-lg bg-surface-3')
						: memorySlider(h, {
								systemKiB: systemMemory,
								value: sliding.memory ?? shared.memory.maximum,
								label: intl.formatMessage(m.memory),
								onInput: (value) => SettingsMessage.Slid({ field: 'memory', value }),
								onChange: (value) => SettingsMessage.Rested({ field: 'memory', value }),
							}),
					h.p.class('m-0 mt-1 leading-tight').children(intl.formatMessage(m.memoryDescription)),
				),
				SettingsFieldRow(h, {
					title: intl.formatMessage(m.javaArguments),
					description: intl.formatMessage(m.javaArgumentsDescription),
					control: draftInput(h, {
						field: 'jvmArgs',
						id: 'java-args',
						label: intl.formatMessage(m.javaArguments),
						placeholder: intl.formatMessage(m.javaArgumentsPlaceholder),
						text: drafts.jvmArgs ?? formatArgs(shared.jvmArgs),
					}),
				}),
				SettingsFieldRow(h, {
					title: intl.formatMessage(m.environmentVariables),
					description: intl.formatMessage(m.environmentVariablesDescription),
					control: draftInput(h, {
						field: 'envVars',
						id: 'env-vars',
						label: intl.formatMessage(m.environmentVariables),
						placeholder: intl.formatMessage(m.environmentVariablesPlaceholder),
						text: drafts.envVars ?? formatEnvVars(shared.envVars),
					}),
				}),
			),
	)
}

const windowMessages = defineMessages({
	fullscreen: {
		id: 'app.settings.default-instance-options.fullscreen.title',
		defaultMessage: 'Fullscreen',
	},
	fullscreenDescription: {
		id: 'app.settings.default-instance-options.fullscreen.description',
		defaultMessage: 'Start instances in fullscreen by updating their options.txt file.',
	},
	width: { id: 'app.settings.default-instance-options.width.title', defaultMessage: 'Width' },
	widthDescription: {
		id: 'app.settings.default-instance-options.width.description',
		defaultMessage: 'The width of the game window when launched.',
	},
	widthPlaceholder: {
		id: 'app.settings.default-instance-options.width.placeholder',
		defaultMessage: 'Enter width...',
	},
	height: { id: 'app.settings.default-instance-options.height.title', defaultMessage: 'Height' },
	heightDescription: {
		id: 'app.settings.default-instance-options.height.description',
		defaultMessage: 'The height of the game window when launched.',
	},
	heightPlaceholder: {
		id: 'app.settings.default-instance-options.height.placeholder',
		defaultMessage: 'Enter height...',
	},
})

export const WindowTab = (h: Html.H<SettingsMessage>, { intl, client }: SystemContext) => {
	const m = windowMessages
	const size = client.gameResolution
	const row = (title: string, description: string, control: View.Content<SettingsMessage>) =>
		h.div
			.class('flex items-center justify-between gap-4')
			.children(
				h.div
					.class('flex flex-col gap-1')
					.children(
						h.h2.class('m-0 text-lg font-semibold text-contrast').children(title),
						h.p.class('m-0 leading-tight').children(description),
					),
				control,
			)
	const sizeInput = (key: 'width' | 'height', title: string, placeholder: string) =>
		Input(h, {
			id: key,
			type: 'number',
			min: 1,
			max: 65535,
			value: size[key],
			placeholder,
			disabled: client.forceFullscreen,
			autocomplete: 'off',
			// The width a browser gives a number field of its own.
			wrapperClass: 'w-[250px] shrink-0',
			inputAttrs: { 'aria-label': title },
			onInput: (value) => {
				const next = whole(value)
				return next === undefined || next < 1 || next > 65535
					? SettingsMessage.Done()
					: setClient(client, { gameResolution: { ...size, [key]: next } })
			},
		})
	return h.div.class('flex flex-col gap-6').children(
		row(
			intl.formatMessage(m.fullscreen),
			intl.formatMessage(m.fullscreenDescription),
			Toggle(h, {
				id: 'fullscreen',
				label: intl.formatMessage(m.fullscreen),
				value: client.forceFullscreen,
				onInput: (forceFullscreen) => setClient(client, { forceFullscreen }),
			}),
		),
		row(
			intl.formatMessage(m.width),
			intl.formatMessage(m.widthDescription),
			sizeInput('width', intl.formatMessage(m.width), intl.formatMessage(m.widthPlaceholder)),
		),
		row(
			intl.formatMessage(m.height),
			intl.formatMessage(m.heightDescription),
			sizeInput('height', intl.formatMessage(m.height), intl.formatMessage(m.heightPlaceholder)),
		),
	)
}

const hookMessages = defineMessages({
	preLaunch: {
		id: 'app.settings.default-instance-options.pre-launch-hook.title',
		defaultMessage: 'Pre-launch hook',
	},
	preLaunchPlaceholder: {
		id: 'app.settings.default-instance-options.pre-launch-hook.placeholder',
		defaultMessage: 'Enter pre-launch command...',
	},
	preLaunchDescription: {
		id: 'app.settings.default-instance-options.pre-launch-hook.description',
		defaultMessage: 'Runs before the instance starts.',
	},
	wrapper: {
		id: 'app.settings.default-instance-options.wrapper-hook.title',
		defaultMessage: 'Wrapper hook',
	},
	wrapperPlaceholder: {
		id: 'app.settings.default-instance-options.wrapper-hook.placeholder',
		defaultMessage: 'Enter wrapper command...',
	},
	wrapperDescription: {
		id: 'app.settings.default-instance-options.wrapper-hook.description',
		defaultMessage: 'Command used to wrap the Minecraft launch process.',
	},
	postExit: {
		id: 'app.settings.default-instance-options.post-exit-hook.title',
		defaultMessage: 'Post-exit hook',
	},
	postExitPlaceholder: {
		id: 'app.settings.default-instance-options.post-exit-hook.placeholder',
		defaultMessage: 'Enter post-exit command...',
	},
	postExitDescription: {
		id: 'app.settings.default-instance-options.post-exit-hook.description',
		defaultMessage: 'Runs after the game closes.',
	},
	variables: {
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

export const LaunchHooksTab = (h: Html.H<SettingsMessage>, { intl, shared }: SystemContext) => {
	const m = hookMessages
	const hookRow = (
		key: keyof SharedSettings['hooks'],
		title: string,
		placeholder: string,
		description: string,
	) =>
		SettingsFieldRow(h, {
			title,
			description,
			control: Input(h, {
				id: key,
				value: shared.hooks[key] ?? '',
				placeholder,
				autocomplete: 'off',
				wrapperClass: 'w-full',
				inputAttrs: { 'aria-label': title },
				onInput: (value) => {
					const command = String(value ?? '')
					return setShared(shared, {
						hooks: { ...shared.hooks, [key]: command.trim() === '' ? null : command },
					})
				},
			}),
		})
	return h.div
		.class('flex flex-col gap-6')
		.children(
			hookRow(
				'preLaunch',
				intl.formatMessage(m.preLaunch),
				intl.formatMessage(m.preLaunchPlaceholder),
				intl.formatMessage(m.preLaunchDescription),
			),
			hookRow(
				'wrapper',
				intl.formatMessage(m.wrapper),
				intl.formatMessage(m.wrapperPlaceholder),
				intl.formatMessage(m.wrapperDescription),
			),
			hookRow(
				'postExit',
				intl.formatMessage(m.postExit),
				intl.formatMessage(m.postExitPlaceholder),
				intl.formatMessage(m.postExitDescription),
			),
			h.div
				.class('m-0 leading-tight')
				.children(
					intl.formatMessage(m.variables),
					h.ul
						.class('my-4 pl-10')
						.children(
							[m.instName, m.instId, m.instDir, m.instMcDir, m.instJava, m.instJavaArgs].map(
								(message) => h.li.key(message.id).children(intl.formatMessage(message)),
							),
						),
				),
		)
}

const resourceMessages = defineMessages({
	appDirectory: {
		id: 'app.settings.resource-management.app-directory.title',
		defaultMessage: 'App directory',
	},
	appDirectoryDescription: {
		id: 'app.settings.resource-management.app-directory.description',
		defaultMessage: 'Where Amberite stores instances and other files.',
	},
	pending: {
		id: 'app.settings.resource-management.app-directory.pending',
		defaultMessage: 'Your app directory will move to {path} the next time Amberite opens.',
	},
	cancelMove: {
		id: 'app.settings.resource-management.app-directory.cancel-move',
		defaultMessage: 'Cancel move',
	},
	moveNow: {
		id: 'app.settings.resource-management.app-directory.move-now',
		defaultMessage: 'Move and restart now',
	},
	openInFinder: {
		id: 'app.settings.resource-management.app-directory.open-in-finder',
		defaultMessage: 'Open in Finder',
	},
	openInExplorer: {
		id: 'app.settings.resource-management.app-directory.open-in-explorer',
		defaultMessage: 'Open in File Explorer',
	},
	openFolder: {
		id: 'app.settings.resource-management.app-directory.open-folder',
		defaultMessage: 'Open folder',
	},
	change: {
		id: 'app.settings.resource-management.app-directory.change',
		defaultMessage: 'Change directory',
	},
	changeToDefault: {
		id: 'app.settings.resource-management.app-directory.change-to-default',
		defaultMessage: 'Change to default',
	},
	downloads: {
		id: 'app.settings.resource-management.maximum-concurrent-downloads.title',
		defaultMessage: 'Maximum concurrent downloads',
	},
	downloadsDescription: {
		id: 'app.settings.resource-management.maximum-concurrent-downloads.description',
		defaultMessage:
			'Number of files the app can download at once. Lower this if downloads are unreliable on your connection. Requires an app restart.',
	},
	writes: {
		id: 'app.settings.resource-management.maximum-concurrent-writes.title',
		defaultMessage: 'Maximum concurrent writes',
	},
	writesDescription: {
		id: 'app.settings.resource-management.maximum-concurrent-writes.description',
		defaultMessage:
			'Number of files the app can write to disk at once. Lower this if you frequently encounter I/O errors. Requires an app restart.',
	},
})

export const ResourcesTab = (
	h: Html.H<SettingsMessage>,
	{ intl, client, sliding, platform }: SystemContext,
	directory: AppDirectory | undefined,
) => {
	const m = resourceMessages
	const countRow = (
		key: 'maxConcurrentDownloads' | 'maxConcurrentWrites',
		title: string,
		description: string,
		max: number,
		first: boolean,
	) =>
		h.div.class('flex flex-col gap-2.5').children(
			h.h2.class('m-0 text-lg font-semibold text-contrast', first && 'mt-4').children(title),
			Slider(h, {
				value: sliding[key] ?? client[key],
				min: 1,
				max,
				label: title,
				onInput: (value) => SettingsMessage.Slid({ field: key, value }),
				onChange: (value) => SettingsMessage.Rested({ field: key, value }),
			}),
			h.p.class('m-0 leading-tight text-secondary').children(description),
		)
	const openLabel =
		platform === 'windows' ? m.openInExplorer : platform === 'macos' ? m.openInFinder : m.openFolder
	return h.div.class('flex flex-col gap-6').children(
		ContentStorage(h, {}),
		h.section
			.attr('aria-labelledby', 'app-directory-title')
			.class('flex flex-col gap-2.5')
			.children(
				h.div
					.class('flex flex-col gap-1')
					.children(
						h.h2
							.id('app-directory-title')
							.class('m-0 text-lg font-semibold text-contrast')
							.children(intl.formatMessage(m.appDirectory)),
						h.p.class('m-0 text-secondary').children(intl.formatMessage(m.appDirectoryDescription)),
					),
				h.div
					.class(
						'flex flex-col gap-3 rounded-2xl border border-solid border-surface-5 bg-surface-3 p-4',
					)
					.children(
						directory !== undefined &&
							Button(h, { size: 'lg' })
								.class('w-full !justify-between text-left')
								.on('click', SettingsMessage.ClickedCopyDirectory({ path: directory.current }))
								.children(
									h.span
										.class('min-w-0 truncate text-base font-semibold text-primary')
										.children(directory.current),
									ClipboardCopyIcon(h)
										.class('size-5 shrink-0 text-secondary')
										.attr('aria-hidden', 'true'),
								),
						directory?.movingTo != null &&
							Admonition(h, {
								type: 'warning',
								body: intl.formatMessage(m.pending, { path: directory.movingTo }),
								actions: [
									h.div
										.class('flex flex-wrap gap-2')
										.children(
											Button(h, { type: 'outlined' })
												.on('click', SettingsMessage.ClickedCancelMove())
												.children(XIcon(h), intl.formatMessage(m.cancelMove)),
											Button(h, { type: 'colored', color: 'red' })
												.on('click', SettingsMessage.ClickedRestartToMove())
												.children(RefreshCwIcon(h), intl.formatMessage(m.moveNow)),
										),
								],
							}),
						h.div.class('flex flex-wrap gap-2').children(
							Button(h, { disabled: directory === undefined })
								.on('click', SettingsMessage.ClickedOpenFolder({ folder: 'data' }))
								.children(FolderOpenIcon(h), intl.formatMessage(openLabel)),
							Button(h)
								.on('click', SettingsMessage.ClickedChangeDirectory())
								.children(FolderSearchIcon(h), intl.formatMessage(m.change)),
							client.customDir !== null &&
								Button(h, { type: 'quiet' })
									.on('click', SettingsMessage.ClickedDefaultDirectory())
									.children(intl.formatMessage(m.changeToDefault)),
						),
					),
			),
		countRow(
			'maxConcurrentDownloads',
			intl.formatMessage(m.downloads),
			intl.formatMessage(m.downloadsDescription),
			10,
			true,
		),
		countRow(
			'maxConcurrentWrites',
			intl.formatMessage(m.writes),
			intl.formatMessage(m.writesDescription),
			50,
			false,
		),
	)
}

const troubleshootingMessages = defineMessages({
	backups: {
		id: 'app.settings.resource-management.app-database-backups.title',
		defaultMessage: 'App database backups',
	},
	openBackups: {
		id: 'app.settings.resource-management.app-database-backups.open-folder',
		defaultMessage: 'Open backups folder',
	},
	backupsDescription: {
		id: 'app.settings.resource-management.app-database-backups.description',
		defaultMessage:
			'Backups of important app data are stored here in case you need to recover them later.',
	},
	debugInfo: {
		id: 'app.settings.resource-management.debug-info.title',
		defaultMessage: 'Debug info',
	},
	debugInfoDescription: {
		id: 'app.settings.resource-management.debug-info.description',
		defaultMessage:
			'Export app logs and diagnostic data to a ZIP file to share when asking for help.',
	},
	exportDebugInfo: {
		id: 'app.settings.resource-management.debug-info.export',
		defaultMessage: 'Export debug info',
	},
	copyDetails: {
		id: 'app.settings.resource-management.always-show-copy-details.title',
		defaultMessage: 'Always show inspect details',
	},
	copyDetailsDescription: {
		id: 'app.settings.resource-management.always-show-copy-details.description',
		defaultMessage:
			'Show the Inspect details action while an install is queued or running. It is always available for failed or interrupted installs.',
	},
})

export const TroubleshootingTab = (
	h: Html.H<SettingsMessage>,
	{ intl, client }: SystemContext,
	{ exporting }: { readonly exporting: boolean },
) => {
	const m = troubleshootingMessages
	return h.div.class('flex flex-col gap-6').children(
		SettingsFieldRow(h, {
			title: intl.formatMessage(m.backups),
			description: intl.formatMessage(m.backupsDescription),
			muted: true,
			control: Button(h)
				.class('w-fit')
				.on('click', SettingsMessage.ClickedOpenFolder({ folder: 'databaseBackups' }))
				.children(FolderOpenIcon(h), intl.formatMessage(m.openBackups)),
		}),
		SettingsFieldRow(h, {
			title: intl.formatMessage(m.debugInfo),
			description: intl.formatMessage(m.debugInfoDescription),
			muted: true,
			control: Button(h, { loading: exporting })
				.class('w-fit')
				.on('click', SettingsMessage.ClickedExportDebugInfo())
				.children(DownloadIcon(h), intl.formatMessage(m.exportDebugInfo)),
		}),
		SettingsToggleRow(h, {
			id: 'always-show-copy-details',
			heading: 'h2',
			title: intl.formatMessage(m.copyDetails),
			description: intl.formatMessage(m.copyDetailsDescription),
			value: client.alwaysShowCopyDetails,
			onInput: (alwaysShowCopyDetails) => setClient(client, { alwaysShowCopyDetails }),
		}),
	)
}
