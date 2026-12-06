// A world is everything the fake answers with: plain typed data, the same for both UIs. Agents
// write and edit worlds; nothing in one depends on time or on a real stack.

import type { LocalEvent } from '@amberite/contracts/app'
import type { CoreEvent, Topic } from '@amberite/contracts/core'
import type { EngineEvent } from '@amberite/contracts/engine'
import type { ApiError } from '@amberite/contracts/protocol'

import type { BodyOf, ParamsOf, QueryOf, ResponseOf, RouteKey } from './routes.ts'

/** Where the fake lives. Both UIs are built and opened against these. */
export const ORIGINS = {
	page: 'http://app.amberite.test',
	local: 'http://local.amberite.test/s',
	/** `<cores><index>` is a Core's base, as `connectCore` hands it out. */
	cores: 'http://cores.amberite.test/',
	backend: 'https://backend.amberite.test',
} as const

/**
 * One answer to a route. Each input part it names must equal the request's; a part left out
 * matches anything. The first answer that fits is used.
 */
type Answer<K extends RouteKey> = {
	/** Which Core answers it, by index; the App when left out. */
	readonly core?: number
	readonly params?: ParamsOf<K>
	readonly query?: QueryOf<K>
	readonly body?: BodyOf<K>
} & ({ readonly answer: ResponseOf<K> } | { readonly status: number; readonly error: ApiError })

type Answers = { readonly [K in RouteKey]?: ReadonlyArray<Answer<K>> }

/** An answer from a host outside Amberite, such as Modrinth's API. */
interface External {
	readonly status: number
	readonly type: string
	readonly body: string
}

export interface World {
	/** What the page's clock starts at. */
	readonly now: number
	readonly answers: Answers
	/** By `METHOD url`. */
	readonly external: Readonly<Record<string, External>>
	/** What the App's event socket sends once it opens. */
	readonly appEvents: ReadonlyArray<LocalEvent>
	/** Per Core index, what its event socket sends back when a topic is subscribed. */
	readonly coreEvents: Readonly<
		Record<
			number,
			ReadonlyArray<{
				readonly topic: Topic
				readonly send: ReadonlyArray<CoreEvent | EngineEvent>
			}>
		>
	>
}
