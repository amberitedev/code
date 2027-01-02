import type { Process } from '@amberite/contracts/engine'
import { defineMessages, type MessageDescriptor, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'

const messages = defineMessages({
	stopping: { id: 'instance.action.stopping', defaultMessage: 'Stopping...' },
	forceStop: { id: 'app.instance.action.force-stop', defaultMessage: 'Force stop' },
})

/** What a stop button says and does now. */
export interface Stop<M> {
	readonly label: string
	readonly disabled: boolean
	readonly onPick: M
}

/**
 * The stop button of the instance's running game, or undefined when none runs. It first asks the game
 * to save and close. Only when that takes too long, or can't be done, does it end it without saving.
 * `ask` names that first press.
 */
export const stopOf = <M>(
	intl: VIntl,
	processes: ReadonlyArray<Process>,
	instanceId: string,
	message: (force: boolean) => M,
	ask: MessageDescriptor = commonMessages.stopButton,
): Stop<M> | undefined => {
	const stop = processes.find((process) => process.instanceId === instanceId)?.stop
	return (
		stop && {
			label: intl.formatMessage(
				{
					ask,
					asked: messages.stopping,
					force: messages.forceStop,
				}[stop],
			),
			disabled: stop === 'asked',
			onPick: message(stop === 'force'),
		}
	)
}
