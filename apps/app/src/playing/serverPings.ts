import { Engine } from '@amberite/client-runtime/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Query } from 'effect/ui'

const Ping = Schema.Struct({
	online: Schema.Number,
	max: Schema.Number,
	ping: Schema.NullOr(Schema.Number),
})

/** Each server's ping, by address. An unreachable server is null. */
export class ServerPings extends Query.Service<ServerPings>()('playing/ServerPings', {
	args: { addresses: Schema.Array(Schema.String) },
	success: Schema.Record(Schema.String, Schema.NullOr(Ping)),
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ addresses }) =>
					Effect.forEach(
						addresses,
						(address) =>
							engine.GetServerStatus({ address, protocolVersion: null }).pipe(
								Effect.map((status) => ({
									online: status.players?.online ?? 0,
									max: status.players?.max ?? 0,
									ping: status.ping,
								})),
								Effect.orElseSucceed(() => null),
								Effect.map((ping) => [address, ping] as const),
							),
						{ concurrency: 'unbounded' },
					).pipe(Effect.map(Object.fromEntries)),
		),
	)
}
