import { Context, type Effect, Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import type { LogLine, LogSource } from '../types.ts'

/** Structural subset of `Mclogs.Insights.v1.InsightsResponse` read by `ConsolePageLayout`. */
export interface ConsoleCrashProblem {
	readonly message: string
	readonly solutions: ReadonlyArray<{ readonly message: string }>
}

export interface ConsoleCrashAnalysis {
	readonly analysis: {
		readonly problems: ReadonlyArray<ConsoleCrashProblem>
	}
}

export interface ConsoleManagerState {
	readonly logLines: ReadonlyArray<LogLine>
	readonly logSources?: ReadonlyArray<LogSource>
	readonly activeLogSourceIndex?: number
	readonly showCommandInput?: boolean
	readonly disableCommandInput?: boolean
	readonly disableCommandInputTooltip?: string
	readonly loading?: boolean
	readonly canClear?: boolean
	readonly clearDisabled?: boolean
	readonly clearDisabledTooltip?: string
	readonly canDelete?: boolean
	readonly deleteDisabled?: boolean
	readonly deleteDisabledTooltip?: string
	readonly shareDisabled?: boolean
	readonly emptyStateType?: 'server' | 'instance'
	readonly crashAnalysis?: ConsoleCrashAnalysis | null
}

export const initialConsoleManagerState: ConsoleManagerState = {
	logLines: [],
}

export const consoleManagerStateAtom = Atom.make<ConsoleManagerState>(
	initialConsoleManagerState,
).pipe(Atom.keepAlive)

/** Shared console state (`provideConsoleManager` / `injectConsoleManager`). */
export const ConsoleManagerStateKey = UiAtom.share(consoleManagerStateAtom, {
	name: 'ConsoleManagerState',
})

export interface ConsoleManagerContext {
	readonly sendCommand?: (cmd: string) => Effect.Effect<void>
	readonly selectLogSource?: (index: number) => Effect.Effect<void>
	readonly clear?: Effect.Effect<void>
	readonly deleteLog?: Effect.Effect<void>
	readonly dismissCrash?: Effect.Effect<void>
}

export class ConsoleManager extends Context.Service<ConsoleManager, ConsoleManagerContext>()(
	'ui/ConsoleManager',
) {}

export class SendConsoleCommand extends Command.Service<SendConsoleCommand>()(
	'ui/console/SendCommand',
	{ args: { command: Schema.String } },
) {}

export class SelectConsoleLogSource extends Command.Service<SelectConsoleLogSource>()(
	'ui/console/SelectLogSource',
	{ args: { index: Schema.Number } },
) {}

export class ClearConsole extends Command.Service<ClearConsole>()('ui/console/Clear', {}) {}

export class DeleteConsoleLog extends Command.Service<DeleteConsoleLog>()(
	'ui/console/DeleteLog',
	{},
) {}

export class DismissConsoleCrash extends Command.Service<DismissConsoleCrash>()(
	'ui/console/DismissCrash',
	{},
) {}
