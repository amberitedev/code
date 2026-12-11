import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
import { Command } from 'effect/ui'

/**
 * Starts, stops, restarts or kills a server: a long op on its Core, which ends once done. The
 * App provides the layer: `ChangePower` sent through `Cores.op`.
 */
export class ChangeServerPower extends Command.Service<ChangeServerPower>()(
	'servers/ChangeServerPower',
	{
		args: {
			coreId: Schema.String,
			serverId: Schema.String,
			action: Schema.Literals(['Start', 'Stop', 'Restart', 'Kill']),
		},
		error: ApiCallError,
	},
) {}
