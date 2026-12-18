import { type Instance, type InstanceUpdate } from '@amberite/contracts/engine'
import * as Schema from 'effect/Schema'

/**
 * The settings modal's edits, as its fields hold them. A null field follows the App's settings;
 * launch arguments and environment variables are text, one per line.
 */
export const SettingsDraft = Schema.Struct({
	name: Schema.String,
	javaPath: Schema.NullOr(Schema.String),
	memory: Schema.NullOr(Schema.Number),
	launchArgs: Schema.NullOr(Schema.String),
	envVars: Schema.NullOr(Schema.String),
	fullscreen: Schema.NullOr(Schema.Boolean),
	resolution: Schema.NullOr(Schema.Struct({ width: Schema.Number, height: Schema.Number })),
	hooks: Schema.NullOr(
		Schema.Struct({ preLaunch: Schema.String, wrapper: Schema.String, postExit: Schema.String }),
	),
})
export type SettingsDraft = typeof SettingsDraft.Type

export const settingsDraft = (instance: Instance): SettingsDraft => {
	const { preLaunch, wrapper, postExit } = instance.hooks
	return {
		name: instance.name,
		javaPath: instance.javaPath,
		memory: instance.memory?.maximum ?? null,
		launchArgs: instance.extraLaunchArgs?.join('\n') ?? null,
		envVars:
			instance.customEnvVars?.map(({ name, value }) => `${name}=${value}`).join('\n') ?? null,
		fullscreen: instance.forceFullscreen,
		resolution: instance.gameResolution,
		hooks:
			preLaunch === null && wrapper === null && postExit === null
				? null
				: { preLaunch: preLaunch ?? '', wrapper: wrapper ?? '', postExit: postExit ?? '' },
	}
}

const lines = (text: string) =>
	text
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '')

const orNull = (text: string) => (text.trim() === '' ? null : text.trim())

/** What saving the draft changes. An empty name keeps the instance's. */
export const instanceUpdate = (draft: SettingsDraft): InstanceUpdate => ({
	...(draft.name.trim() === '' ? {} : { name: draft.name.trim() }),
	javaPath: draft.javaPath === null ? null : orNull(draft.javaPath),
	memory: draft.memory === null ? null : { maximum: Math.max(512, Math.round(draft.memory)) },
	extraLaunchArgs: draft.launchArgs === null ? null : lines(draft.launchArgs),
	customEnvVars:
		draft.envVars === null
			? null
			: lines(draft.envVars).map((line) => {
					const split = line.indexOf('=')
					return split === -1
						? { name: line, value: '' }
						: { name: line.slice(0, split).trim(), value: line.slice(split + 1).trim() }
				}),
	forceFullscreen: draft.fullscreen,
	gameResolution:
		draft.resolution === null
			? null
			: {
					width: Math.max(1, Math.round(draft.resolution.width)),
					height: Math.max(1, Math.round(draft.resolution.height)),
				},
	hooks:
		draft.hooks === null
			? { preLaunch: null, wrapper: null, postExit: null }
			: {
					preLaunch: orNull(draft.hooks.preLaunch),
					wrapper: orNull(draft.hooks.wrapper),
					postExit: orNull(draft.hooks.postExit),
				},
})
