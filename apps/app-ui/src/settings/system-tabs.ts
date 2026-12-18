import type { AppDirectory } from '@amberite/contracts/host'
import type { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

import { JavaInstallations } from '../java/JavaInstallations.ts'
import { ContentStorage } from './ContentStorage.ts'
import { type Draft, SettingsMessage } from './message.ts'
import { fieldRow, section, toggleRow } from './rows.ts'

export interface SystemContext {
	readonly intl: VIntl
	readonly client: ClientSettings
	readonly shared: SharedSettings
	readonly drafts: { readonly [Field in Draft]?: string | undefined }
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
			'Show Modrinth App as your current activity on Discord. This does not affect Rich Presence added to instances by mods. Requires an app restart.',
	},
})

export const PrivacyTab = (h: Html.H<SettingsMessage>, { intl, client }: SystemContext) =>
	h.div.class('flex flex-col gap-6').children(
		toggleRow(h, {
			id: 'telemetry',
			title: intl.formatMessage(privacyMessages.telemetry),
			description: intl.formatMessage(privacyMessages.telemetryDescription),
			value: client.telemetry,
			onInput: (telemetry) => setClient(client, { telemetry }),
		}),
		toggleRow(h, {
			id: 'discord-rpc',
			title: intl.formatMessage(privacyMessages.discord),
			description: intl.formatMessage(privacyMessages.discordDescription),
			value: client.discordRpc,
			onInput: (discordRpc) => setClient(client, { discordRpc }),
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
	{ intl, shared, drafts }: SystemContext,
) =>
	h.div.class('flex flex-col').children(
		section(h, {
			first: true,
			title: intl.formatMessage(javaMessages.javaInstallations),
			children: [JavaInstallations(h, {})],
		}),
		h.div
			.class('mt-6 flex flex-col gap-6 border-0 border-t border-solid border-surface-5 pt-6')
			.children(
				fieldRow(h, {
					title: intl.formatMessage(javaMessages.memory),
					description: intl.formatMessage(javaMessages.memoryDescription),
					control: Input(h, {
						id: 'max-memory',
						type: 'number',
						min: 512,
						step: 256,
						value: shared.memory.maximum,
						suffix: ['MB'],
						wrapperClass: 'w-48',
						inputAttrs: { 'aria-label': intl.formatMessage(javaMessages.memory) },
						onInput: (value) => {
							const maximum = whole(value)
							return maximum === undefined || maximum < 512
								? SettingsMessage.Done()
								: setShared(shared, { memory: { maximum } })
						},
					}),
				}),
				fieldRow(h, {
					title: intl.formatMessage(javaMessages.javaArguments),
					description: intl.formatMessage(javaMessages.javaArgumentsDescription),
					control: draftInput(h, {
						field: 'jvmArgs',
						id: 'java-args',
						label: intl.formatMessage(javaMessages.javaArguments),
						placeholder: intl.formatMessage(javaMessages.javaArgumentsPlaceholder),
						text: drafts.jvmArgs ?? formatArgs(shared.jvmArgs),
					}),
				}),
				fieldRow(h, {
					title: intl.formatMessage(javaMessages.environmentVariables),
					description: intl.formatMessage(javaMessages.environmentVariablesDescription),
					control: draftInput(h, {
						field: 'envVars',
						id: 'env-vars',
						label: intl.formatMessage(javaMessages.environmentVariables),
						placeholder: intl.formatMessage(javaMessages.environmentVariablesPlaceholder),
						text: drafts.envVars ?? formatEnvVars(shared.envVars),
					}),
				}),
			),
	)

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
	const size = client.gameResolution
	const sizeRow = (
		key: 'width' | 'height',
		title: string,
		description: string,
		placeholder: string,
	) =>
		h.div.class('flex items-center justify-between gap-4').children(
			h.div.children(
				h.h3.class('m-0 text-lg font-semibold text-contrast').children(title),
				h.p.class('m-0 mt-1 text-secondary').children(description),
			),
			Input(h, {
				id: key,
				type: 'number',
				min: 1,
				max: 65535,
				value: size[key],
				placeholder,
				disabled: client.forceFullscreen,
				wrapperClass: 'w-40 shrink-0',
				inputAttrs: { 'aria-label': title },
				onInput: (value) => {
					const next = whole(value)
					return next === undefined || next < 1 || next > 65535
						? SettingsMessage.Done()
						: setClient(client, { gameResolution: { ...size, [key]: next } })
				},
			}),
		)
	return h.div.class('flex flex-col gap-6').children(
		toggleRow(h, {
			id: 'fullscreen',
			title: intl.formatMessage(windowMessages.fullscreen),
			description: intl.formatMessage(windowMessages.fullscreenDescription),
			value: client.forceFullscreen,
			onInput: (forceFullscreen) => setClient(client, { forceFullscreen }),
		}),
		sizeRow(
			'width',
			intl.formatMessage(windowMessages.width),
			intl.formatMessage(windowMessages.widthDescription),
			intl.formatMessage(windowMessages.widthPlaceholder),
		),
		sizeRow(
			'height',
			intl.formatMessage(windowMessages.height),
			intl.formatMessage(windowMessages.heightDescription),
			intl.formatMessage(windowMessages.heightPlaceholder),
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
		fieldRow(h, {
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
			h.div.children(
				h.p.class('m-0 text-secondary').children(intl.formatMessage(m.variables)),
				h.ul
					.class('m-0 mt-2 flex flex-col gap-1 pl-5 text-secondary')
					.children(
						[m.instName, m.instId, m.instDir, m.instMcDir, m.instJava, m.instJavaArgs].map(
							(message) => h.li.key(message.id).children(intl.formatMessage(message)),
						),
					),
			),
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
	{ intl, client }: SystemContext,
	directory: AppDirectory | undefined,
) => {
	const m = resourceMessages
	const countRow = (
		key: 'maxConcurrentDownloads' | 'maxConcurrentWrites',
		title: string,
		description: string,
	) =>
		fieldRow(h, {
			title,
			description,
			control: Input(h, {
				id: key,
				type: 'number',
				min: 1,
				max: 100,
				value: client[key],
				wrapperClass: 'w-40',
				inputAttrs: { 'aria-label': title },
				onInput: (value) => {
					const next = whole(value)
					return next === undefined || next < 1 || next > 100
						? SettingsMessage.Done()
						: setClient(client, { [key]: next })
				},
			}),
		})
	return h.div.children(
		section(h, { first: true, children: ContentStorage(h, {}) }),
		section(h, {
			children: fieldRow(h, {
				title: intl.formatMessage(m.appDirectory),
				description: intl.formatMessage(m.appDirectoryDescription),
				control: [
					h.code
						.class('block w-full truncate rounded-xl bg-button-bg px-4 py-2.5 text-sm text-primary')
						.attr('title', directory?.current)
						.children(directory?.current ?? ''),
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
						Button(h)
							.on('click', SettingsMessage.ClickedOpenFolder({ folder: 'data' }))
							.children(FolderOpenIcon(h), intl.formatMessage(m.openFolder)),
						Button(h)
							.on('click', SettingsMessage.ClickedChangeDirectory())
							.children(FolderIcon(h), intl.formatMessage(m.change)),
						client.customDir !== null &&
							Button(h, { type: 'quiet' })
								.on('click', SettingsMessage.ClickedDefaultDirectory())
								.children(intl.formatMessage(m.changeToDefault)),
					),
				],
			}),
		}),
		section(h, {
			children: [
				countRow(
					'maxConcurrentDownloads',
					intl.formatMessage(m.downloads),
					intl.formatMessage(m.downloadsDescription),
				),
				countRow(
					'maxConcurrentWrites',
					intl.formatMessage(m.writes),
					intl.formatMessage(m.writesDescription),
				),
			],
		}),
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
		fieldRow(h, {
			title: intl.formatMessage(m.backups),
			description: intl.formatMessage(m.backupsDescription),
			control: Button(h)
				.class('w-fit')
				.on('click', SettingsMessage.ClickedOpenFolder({ folder: 'databaseBackups' }))
				.children(FolderOpenIcon(h), intl.formatMessage(m.openBackups)),
		}),
		fieldRow(h, {
			title: intl.formatMessage(m.debugInfo),
			description: intl.formatMessage(m.debugInfoDescription),
			control: Button(h, { loading: exporting })
				.class('w-fit')
				.on('click', SettingsMessage.ClickedExportDebugInfo())
				.children(DownloadIcon(h), intl.formatMessage(m.exportDebugInfo)),
		}),
		toggleRow(h, {
			id: 'always-show-copy-details',
			title: intl.formatMessage(m.copyDetails),
			description: intl.formatMessage(m.copyDetailsDescription),
			value: client.alwaysShowCopyDetails,
			onInput: (alwaysShowCopyDetails) => setClient(client, { alwaysShowCopyDetails }),
		}),
	)
}
