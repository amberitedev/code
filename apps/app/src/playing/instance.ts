import type { Instance, Process } from '@amberite/contracts/engine'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'

/** The loader and Minecraft version, as "Fabric 1.21.1". */
export const loaderLabel = (instance: Pick<Instance, 'loader' | 'gameVersion'>) =>
	[formatLoaderLabel(instance.loader), instance.gameVersion].filter(Boolean).join(' ')

const durationMessages = defineMessages({
	seconds: {
		id: 'duration.seconds',
		defaultMessage: '{count, plural, one {# second} other {# seconds}}',
	},
	minutes: {
		id: 'duration.minutes',
		defaultMessage: '{count, plural, one {# minute} other {# minutes}}',
	},
	hours: { id: 'duration.hours', defaultMessage: '{count, plural, one {# hour} other {# hours}}' },
})

/** Seconds played as its largest whole unit, such as "3 hours". Undefined when never played. */
export const playtimeLabel = (intl: VIntl, seconds: number) => {
	const whole = Math.floor(seconds)
	if (whole <= 0) return undefined
	const hours = Math.floor(whole / 3600)
	if (hours >= 1) return intl.formatMessage(durationMessages.hours, { count: hours })
	const minutes = Math.floor(whole / 60)
	if (minutes >= 1) return intl.formatMessage(durationMessages.minutes, { count: minutes })
	return intl.formatMessage(durationMessages.seconds, { count: whole })
}

/** The name offered for a copy: "Survival (2)", then "Survival (3)" for a copy of that. */
export const copyName = (name: string) => {
	const [, base, count] = /^(.*) \((\d+)\)$/.exec(name) ?? []
	return base === undefined ? `${name} (2)` : `${base} (${Number(count) + 1})`
}

/** Seconds played on this computer, sent to Modrinth or not yet. */
export const timePlayed = (instance: Pick<Instance, 'recentTimePlayed' | 'submittedTimePlayed'>) =>
	instance.recentTimePlayed + instance.submittedTimePlayed

/** The instance's game or its pack is being installed. */
export const isInstalling = (instance: Pick<Instance, 'installStage'>) =>
	instance.installStage === 'minecraftInstalling' || instance.installStage === 'packInstalling'

/** A game of the instance is running. */
export const isPlaying = (processes: ReadonlyArray<Process>, instanceId: string) =>
	processes.some((process) => process.instanceId === instanceId)

/** The instance is in a loaded list of instance ids, such as the hidden or the starting ones. */
export const isListed = (
	result: AsyncResult.AsyncResult<ReadonlyArray<string>, never>,
	id: string,
) => AsyncResult.isSuccess(result) && result.value.includes(id)

/** Played most recently first, then created most recently. */
export const byRecentlyPlayed = (a: Instance, b: Instance) => lastActive(b) - lastActive(a)

/** When it was last played, or created while it never was. */
export const lastActive = (instance: Pick<Instance, 'lastPlayed' | 'created'>) =>
	(instance.lastPlayed ?? instance.created).epochMilliseconds
