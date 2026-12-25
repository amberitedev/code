import type { Instance, InstanceUpdate } from '@amberite/contracts/engine'
import type { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import * as Schema from 'effect/Schema'

/** The instance settings' sections, in their sidebar order. */
export const SettingsSection = Schema.Literals([
	'general',
	'installation',
	'sharing',
	'troubleshooting',
	'sandbox',
	'java',
	'window',
	'hooks',
])
export type SettingsSection = typeof SettingsSection.Type

/** The sections that follow the App's settings until the instance customizes them. */
export const CustomSection = Schema.Literals(['sandbox', 'java', 'window', 'hooks'])
export type CustomSection = typeof CustomSection.Type

/** A field typed into, which saves once typing rests or it loses focus. */
export const DraftField = Schema.Literals([
	'name',
	'javaArgs',
	'envVars',
	'width',
	'height',
	'preLaunch',
	'wrapper',
	'postExit',
])
export type DraftField = typeof DraftField.Type

/** Whether the instance sets any of the section's values itself. */
export const customizes = (instance: Instance, section: CustomSection): boolean => {
	switch (section) {
		case 'sandbox':
			return Object.values(instance.sandbox).some((value) => value !== null)
		case 'java':
			return (
				instance.memory !== null ||
				instance.javaPath !== null ||
				instance.extraLaunchArgs !== null ||
				instance.customEnvVars !== null
			)
		case 'window':
			return instance.forceFullscreen !== null || instance.gameResolution !== null
		case 'hooks':
			return Object.values(instance.hooks).some((value) => value !== null)
	}
}

/** The section's values as the instance has them, which Customize brings back after a reset. */
export const customValues = (instance: Instance, section: CustomSection): InstanceUpdate => {
	switch (section) {
		case 'sandbox':
			return { sandbox: instance.sandbox }
		case 'java': {
			const { memory, javaPath, extraLaunchArgs, customEnvVars } = instance
			return { memory, javaPath, extraLaunchArgs, customEnvVars }
		}
		case 'window': {
			const { forceFullscreen, gameResolution } = instance
			return { forceFullscreen, gameResolution }
		}
		case 'hooks':
			return { hooks: instance.hooks }
	}
}

/** The App's values of the section, which an instance takes as its own when it is customized. */
export const appValues = (
	section: CustomSection,
	app: {
		readonly client: ClientSettings
		readonly shared: SharedSettings
		/** The Java the App runs this instance on, or null when it has none yet. */
		readonly javaPath: string | null
	},
): InstanceUpdate => {
	switch (section) {
		case 'sandbox':
			return { sandbox: app.client.sandbox }
		case 'java':
			return {
				memory: app.shared.memory,
				javaPath: app.javaPath,
				extraLaunchArgs: app.shared.jvmArgs,
				customEnvVars: app.shared.envVars.map(([name, value]) => ({ name, value })),
			}
		case 'window': {
			const { forceFullscreen, gameResolution } = app.client
			return { forceFullscreen, gameResolution }
		}
		case 'hooks':
			return { hooks: app.shared.hooks }
	}
}

/** What returns the section to the App's settings. */
export const resetSection = (section: CustomSection): InstanceUpdate => {
	switch (section) {
		case 'sandbox':
			return {
				sandbox: {
					mode: null,
					allowNetwork: null,
					allowDownloads: null,
					allowDocuments: null,
					extraPaths: null,
				},
			}
		case 'java':
			return { memory: null, javaPath: null, extraLaunchArgs: null, customEnvVars: null }
		case 'window':
			return { forceFullscreen: null, gameResolution: null }
		case 'hooks':
			return { hooks: { preLaunch: null, wrapper: null, postExit: null } }
	}
}

/** Java arguments as one line, split on whitespace, as the old App wrote them. */
export const formatArgs = (args: ReadonlyArray<string>) => args.join(' ')
const parseArgs = (text: string) => text.split(/\s+/).filter((arg) => arg !== '')

/** Environment variables as `NAME=value` pairs on one line. */
export const formatEnvVars = (
	vars: ReadonlyArray<{ readonly name: string; readonly value: string }>,
) => vars.map(({ name, value }) => `${name}=${value}`).join(' ')
const parseEnvVars = (text: string) =>
	parseArgs(text).flatMap((pair) => {
		const at = pair.indexOf('=')
		return at > 0 ? [{ name: pair.slice(0, at), value: pair.slice(at + 1) }] : []
	})

/**
 * What saving a typed field changes, or null when the text is not a value it can hold, such as
 * an empty name or a size that is not a whole number. `fallback` is the window size the instance
 * runs at while it follows the App, which a new width or height keeps the other side of.
 */
export const draftUpdate = (
	field: DraftField,
	text: string,
	instance: Instance,
	fallback: { readonly width: number; readonly height: number },
): InstanceUpdate | null => {
	const size = (value: string) => {
		const number = Number(value)
		return value.trim() !== '' && Number.isInteger(number) && number >= 1 && number <= 65535
			? number
			: null
	}
	const current = instance.gameResolution ?? fallback
	switch (field) {
		case 'name': {
			const name = text.trim().slice(0, 80)
			return name === '' ? null : { name }
		}
		case 'javaArgs':
			return { extraLaunchArgs: parseArgs(text) }
		case 'envVars':
			return { customEnvVars: parseEnvVars(text) }
		case 'width': {
			const width = size(text)
			return width === null ? null : { gameResolution: { ...current, width } }
		}
		case 'height': {
			const height = size(text)
			return height === null ? null : { gameResolution: { ...current, height } }
		}
		case 'preLaunch':
		case 'wrapper':
		case 'postExit':
			return { hooks: { ...instance.hooks, [field]: text.trim() === '' ? null : text } }
	}
}

/** What saving several typed fields changes at once, each on top of the ones before it. */
export const draftUpdates = (
	drafts: Readonly<Record<string, string>>,
	instance: Instance,
	fallback: Parameters<typeof draftUpdate>[3],
): InstanceUpdate =>
	DraftField.literals.reduce<InstanceUpdate>((update, field) => {
		const text = drafts[field]
		const { hooks = instance.hooks, gameResolution = instance.gameResolution } = update
		return text === undefined
			? update
			: { ...update, ...draftUpdate(field, text, { ...instance, hooks, gameResolution }, fallback) }
	}, {})
