/** Running games. */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { Forbidden, InstanceNotFound, SessionEnded } from './shared'

export const Process = Schema.Struct({
	processId: Schema.String,
	instanceId: Schema.String,
	instancePath: Schema.String,
	instanceName: Schema.String,
	startTime: Schema.DateTimeUtc,
})
export type Process = typeof Process.Type

/** A game that exited with an error, until it is dismissed or its instance launches again. */
export const GameCrash = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	at: Schema.DateTimeUtc,
})
export type GameCrash = typeof GameCrash.Type

/** The id is not the UUID a running game is named by. */
export class InvalidProcessId extends Schema.TaggedError<InvalidProcessId>()('InvalidProcessId', {
	processId: Schema.String,
}) {
	override get message(): string {
		return `"${this.processId}" is not the id of a running game.`
	}
}

/** Every instance call can be refused by the host's access check. */
const access = [SessionEnded, Forbidden, InstanceNotFound] as const

/** The running games of one instance. */
export const InstanceProcessRpcs = RpcGroup.make(
	Rpc.make('ListInstanceProcesses', {
		payload: { instanceId: Schema.String },
		success: Schema.Array(Process),
		error: Schema.Union(access),
	}),
)

/** Running games, whichever instance. Each call fails only with its own errors. */
export const ProcessRpcs = RpcGroup.make(
	/** The running games of every instance the caller may view, the whole list now, then again after each change. */
	Rpc.make('WatchProcesses', {
		success: Schema.Array(Process),
		error: Schema.Union([SessionEnded, Forbidden]),
		stream: true,
	}),
	/**
	 * The instances the caller may view whose launch has begun and whose game has not started
	 * yet, now and after each change. An instance launches once at a time.
	 */
	Rpc.make('WatchLaunching', {
		success: Schema.Array(Schema.String),
		error: Schema.Union([SessionEnded, Forbidden]),
		stream: true,
	}),
	/** The crashes of every instance the caller may view, now and after each change. */
	Rpc.make('WatchCrashes', {
		success: Schema.Array(GameCrash),
		error: Schema.Union([SessionEnded, Forbidden]),
		stream: true,
	}),
	Rpc.make('DismissCrash', {
		payload: { instanceId: Schema.String },
		error: Schema.Union(access),
	}),
	/** A game that already exited is not an error. */
	Rpc.make('KillProcess', {
		payload: { processId: Schema.String },
		error: Schema.Union([...access, InvalidProcessId]),
	}),
)
