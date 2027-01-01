import type { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import { Slider } from '@amberite/ui/components/base/Slider'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { SettingsCard, SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { JavaInstallations } from '../java/JavaInstallations.ts'
import { memoryAmount, MemorySlider } from '../java/memory-slider.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'
import { AppCache } from './AppCache.ts'
import { AppDirectory } from './AppDirectory.ts'
import { ContentStorage } from './ContentStorage.ts'
import { type Draft, SettingsMessage, type SlidingValues } from './message.ts'
import { switchRow } from './switch-row.ts'

export interface SystemContext {
	readonly intl: VIntl
	readonly client: ClientSettings
	readonly sliding: SlidingValues
}

const setClient = (client: ClientSettings, patch: Partial<ClientSettings>) =>
	SettingsMessage.ChangedClient({ settings: { ...client, ...patch } })

const setShared = (shared: SharedSettings, patch: Partial<SharedSettings>) =>
	SettingsMessage.ChangedShared({ settings: { ...shared, ...patch } })

/** A whole number from a number field; `undefined` while it is empty. */
const whole = (value: string | number | undefined) =>
	typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined

const restartMessages = defineMessages({
	needed: { id: 'app.settings.requires-restart', defaultMessage: 'Requires an app restart.' },
})

export const privacyMessages = defineMessages({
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

/** What the App itself tells others. The account's own privacy is `SocialTab`'s. */
export const AppPrivacy = (h: Html.H<SettingsMessage>, { intl, client }: SystemContext) =>
	SettingsCard(h, {
		children: [
			switchRow(h, {
				id: 'discord-rpc',
				title: intl.formatMessage(privacyMessages.discord),
				description: intl.formatMessage(restartMessages.needed),
				info: intl.formatMessage(privacyMessages.discordDescription),
				value: client.discordRpc,
				onInput: (discordRpc) => setClient(client, { discordRpc }),
			}),
			switchRow(h, {
				id: 'telemetry',
				title: intl.formatMessage(privacyMessages.enableTelemetry),
				description: intl.formatMessage(privacyMessages.telemetryDescription),
				value: client.telemetry,
				onInput: (telemetry) => setClient(client, { telemetry }),
			}),
		],
	})

export const javaMessages = defineMessages({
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
	javaArgumentsInfo: {
		id: 'app.settings.default-instance-options.java-arguments.info',
		defaultMessage:
			'Extra options for Java, separated by spaces, such as -Xss2M. Leave this empty unless a guide or a mod asks for one.',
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
	environmentVariablesInfo: {
		id: 'app.settings.default-instance-options.environment-variables.info',
		defaultMessage:
			'Written as NAME=value, separated by spaces. Leave this empty unless a guide or a mod asks for one.',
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

/** A text field at the end of its row, or under the row's text where that leaves no room. */
const FIELD_WIDTH = 'w-[26rem] max-w-full'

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
		wrapperClass: FIELD_WIDTH,
		inputAttrs: { 'aria-label': label },
		onInput: (value) => SettingsMessage.Typed({ field, value: String(value ?? '') }),
		input: (input) => input.on('change', SettingsMessage.Committed({ field })),
	})

export const windowMessages = defineMessages({
	window: { id: 'app.settings.tabs.window', defaultMessage: 'Window' },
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

const windowCard = (h: Html.H<SettingsMessage>, { intl, client }: SystemContext) => {
	const t = intl.formatMessage
	const m = windowMessages
	const size = client.gameResolution
	const sizeRow = (
		key: 'width' | 'height',
		title: string,
		description: string,
		placeholder: string,
	) =>
		SettingsRow(h, {
			id: key,
			title,
			description,
			control: Input(h, {
				id: key,
				type: 'number',
				min: 1,
				max: 65535,
				value: size[key],
				placeholder,
				disabled: client.forceFullscreen,
				autocomplete: 'off',
				wrapperClass: 'w-40',
				inputAttrs: { 'aria-label': title },
				onInput: (value) => {
					const next = whole(value)
					return next === undefined || next < 1 || next > 65535
						? SettingsMessage.Done()
						: setClient(client, { gameResolution: { ...size, [key]: next } })
				},
			}),
		})
	return SettingsCard(h, {
		title: t(m.window),
		children: [
			switchRow(h, {
				id: 'fullscreen',
				title: t(m.fullscreen),
				description: t(m.fullscreenDescription),
				value: client.forceFullscreen,
				onInput: (forceFullscreen) => setClient(client, { forceFullscreen }),
			}),
			sizeRow('width', t(m.width), t(m.widthDescription), t(m.widthPlaceholder)),
			sizeRow('height', t(m.height), t(m.heightDescription), t(m.heightPlaceholder)),
		],
	})
}

export const hookMessages = defineMessages({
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
	wrapperInfo: {
		id: 'app.settings.default-instance-options.wrapper-hook.info',
		defaultMessage:
			'Starts the game through another program, such as gamemoderun on Linux. Amberite adds the game’s own command after it.',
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

const launchMessages = defineMessages({
	advanced: { id: 'app.settings.launch.advanced', defaultMessage: 'Advanced' },
})

/** How every instance starts, unless it sets its own. What few people need is folded away. */
export const LaunchTab = (
	h: Html.H<SettingsMessage>,
	{
		system,
		shared,
		unread,
		drafts,
		advancedOpen,
		advancedPick,
	}: {
		readonly system: SystemContext
		/** Null until they are read, with `unread` in their place. */
		readonly shared: SharedSettings | null
		readonly unread: View.Content<SettingsMessage>
		readonly drafts: { readonly [Field in Draft]?: string | undefined }
		readonly advancedOpen: boolean
		/** Changes when a search lands in the fold, which then starts open instead of sliding open. */
		readonly advancedPick: number
	},
) => {
	const { intl, sliding } = system
	const t = intl.formatMessage
	const m = javaMessages
	const k = hookMessages
	const hookRow = (
		shared: SharedSettings,
		key: keyof SharedSettings['hooks'],
		text: {
			readonly title: string
			readonly placeholder: string
			readonly description: string
			readonly info?: string
		},
	) =>
		SettingsRow(h, {
			id: key,
			title: text.title,
			description: text.description,
			info: text.info,
			control: Input(h, {
				id: key,
				value: shared.hooks[key] ?? '',
				placeholder: text.placeholder,
				autocomplete: 'off',
				wrapperClass: FIELD_WIDTH,
				inputAttrs: { 'aria-label': text.title },
				onInput: (value) => {
					const command = String(value ?? '')
					return setShared(shared, {
						hooks: { ...shared.hooks, [key]: command.trim() === '' ? null : command },
					})
				},
			}),
		})
	return h.div.class('flex flex-col gap-6').children(
		shared === null
			? unread
			: SettingsCard(h, {
					children: SettingsRow(h, {
						id: 'memory',
						title: t(m.memory),
						description: t(m.memoryDescription),
						control: memoryAmount(h, sliding.memory ?? shared.memory.maximum),
						children: MemorySlider(h, {
							props: { value: sliding.memory ?? shared.memory.maximum, label: t(m.memory) },
							onEmit: {
								Slid: ({ value }) => SettingsMessage.Slid({ field: 'memory', value }),
								Rested: ({ value }) => SettingsMessage.Rested({ field: 'memory', value }),
							},
						}),
					}),
				}),
		windowCard(h, system),
		JavaInstallations(h, {}),
		shared !== null &&
			Accordion(h, {
				key: `advanced-${advancedPick}`,
				props: {
					openByDefault: advancedOpen,
					hasTitle: true,
					buttonClass:
						'flex w-full cursor-pointer flex-col border-none bg-transparent px-1 py-0 text-lg font-semibold',
					contentClass: 'pt-2.5',
				},
				onEmit: {
					OnOpen: () => SettingsMessage.ToggledAdvanced({ open: true }),
					OnClose: () => SettingsMessage.ToggledAdvanced({ open: false }),
				},
				slots: {
					title: h.span.children(t(launchMessages.advanced)),
					body: SettingsCard(h, {
						children: [
							SettingsRow(h, {
								id: 'java-args',
								title: t(m.javaArguments),
								description: t(m.javaArgumentsDescription),
								info: t(m.javaArgumentsInfo),
								control: draftInput(h, {
									field: 'jvmArgs',
									id: 'java-args',
									label: t(m.javaArguments),
									placeholder: t(m.javaArgumentsPlaceholder),
									text: drafts.jvmArgs ?? formatArgs(shared.jvmArgs),
								}),
							}),
							SettingsRow(h, {
								id: 'env-vars',
								title: t(m.environmentVariables),
								description: t(m.environmentVariablesDescription),
								info: t(m.environmentVariablesInfo),
								control: draftInput(h, {
									field: 'envVars',
									id: 'env-vars',
									label: t(m.environmentVariables),
									placeholder: t(m.environmentVariablesPlaceholder),
									text: drafts.envVars ?? formatEnvVars(shared.envVars),
								}),
							}),
							hookRow(shared, 'preLaunch', {
								title: t(k.preLaunch),
								placeholder: t(k.preLaunchPlaceholder),
								description: t(k.preLaunchDescription),
							}),
							hookRow(shared, 'wrapper', {
								title: t(k.wrapper),
								placeholder: t(k.wrapperPlaceholder),
								description: t(k.wrapperDescription),
								info: t(k.wrapperInfo),
							}),
							hookRow(shared, 'postExit', {
								title: t(k.postExit),
								placeholder: t(k.postExitPlaceholder),
								description: t(k.postExitDescription),
							}),
							h.div
								.key('variables')
								.class('px-4 py-3.5 text-base leading-snug text-secondary')
								.children(
									t(k.variables),
									h.ul
										.class('m-0 mt-2 flex flex-col gap-1 pl-5')
										.children(
											[
												k.instName,
												k.instId,
												k.instDir,
												k.instMcDir,
												k.instJava,
												k.instJavaArgs,
											].map((message) => h.li.key(message.id).children(t(message))),
										),
								),
						],
					}),
				},
			}),
	)
}

export const resourceMessages = defineMessages({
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

export const troubleshootingTabMessages = defineMessages({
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
	debugInfoDescription: {
		id: 'app.settings.resource-management.debug-info.description',
		defaultMessage:
			'Export app logs and diagnostic data to a ZIP file to share when asking for help.',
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

export const StorageTab = (h: Html.H<SettingsMessage>, { intl }: SystemContext) => {
	const m = troubleshootingTabMessages
	return h.div.class('flex flex-col gap-6').children(
		ContentStorage(h, {}),
		SettingsCard(h, {
			children: [
				AppDirectory(h, {}),
				SettingsRow(h, {
					id: 'database-backups',
					title: intl.formatMessage(m.backups),
					description: intl.formatMessage(m.backupsDescription),
					control: Button(h)
						.on('click', SettingsMessage.ClickedOpenFolder({ folder: 'databaseBackups' }))
						.children(
							FolderOpenIcon(h).attr('aria-hidden', 'true'),
							intl.formatMessage(m.openBackups),
						),
				}),
			],
		}),
	)
}

export const TroubleshootingTab = (
	h: Html.H<SettingsMessage>,
	{ intl, client, sliding }: SystemContext,
	{ exporting }: { readonly exporting: boolean },
) => {
	const t = intl.formatMessage
	const m = troubleshootingTabMessages
	const countRow = (
		key: 'maxConcurrentDownloads' | 'maxConcurrentWrites',
		title: string,
		info: string,
		max: number,
	) =>
		SettingsRow(h, {
			id: key,
			title,
			description: t(restartMessages.needed),
			info,
			control: h.div.class('w-80 max-w-full').children(
				Slider(h, {
					value: sliding[key] ?? client[key],
					min: 1,
					max,
					label: title,
					onInput: (value) => SettingsMessage.Slid({ field: key, value }),
					onChange: (value) => SettingsMessage.Rested({ field: key, value }),
				}),
			),
		})
	return h.div.class('flex flex-col gap-6').children(
		SettingsCard(h, {
			children: [
				SettingsRow(h, {
					id: 'debug-info',
					title: t(troubleshootingMessages.debugInfoTitle),
					description: t(m.debugInfoDescription),
					control: Button(h, { loading: exporting })
						.on('click', SettingsMessage.ClickedExportDebugInfo())
						.children(
							(exporting ? LoaderCircleIcon(h) : DownloadIcon(h)).attr('aria-hidden', 'true'),
							t(troubleshootingMessages.exportDebugInfo),
						),
				}),
				AppCache(h, { props: { skipConfirm: client.skipNonEssentialWarnings } }),
			],
		}),
		SettingsCard(h, {
			children: [
				countRow(
					'maxConcurrentDownloads',
					t(resourceMessages.downloads),
					t(resourceMessages.downloadsDescription),
					10,
				),
				countRow(
					'maxConcurrentWrites',
					t(resourceMessages.writes),
					t(resourceMessages.writesDescription),
					50,
				),
				switchRow(h, {
					id: 'always-show-copy-details',
					title: t(m.copyDetails),
					description: t(m.copyDetailsDescription),
					value: client.alwaysShowCopyDetails,
					onInput: (alwaysShowCopyDetails) => setClient(client, { alwaysShowCopyDetails }),
				}),
			],
		}),
	)
}
