import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Stream from 'effect/Stream'
import { HttpClientError } from 'effect/http'
import { RpcClientError } from 'effect/rpc'
import { Socket } from 'effect/socket'
import { expect, it } from '@effect/vitest'

import { explaining } from './calls.ts'
import { AccountLocked } from '@amberite/contracts/backend'
import { SignInRefused } from '@amberite/contracts/core'
import { CoreNotOnAccount } from './core.ts'

type Callee = Parameters<typeof explaining>[0]

const CORE_OFF =
	"Can't reach your Core. Check that it is running and that you're online, then try again."
const BACKEND_OFF = 'Could not reach Amberite. Check your connection and try again.'

const socketClosed = (cause: unknown) =>
	new RpcClientError.RpcClientError({
		reason: new Socket.SocketOpenError({ kind: 'Unknown', cause }),
	})

const http = (kind: 'TransportError' | 'StatusCodeError') =>
	new RpcClientError.RpcClientError({
		reason: new HttpClientError.HttpClientErrorSchema({ kind, cause: new Error('dns') }),
	})

/** What a call to `callee` that ends with `cause` fails with. */
const failure = <E>(callee: Callee, cause: Cause.Cause<E>) =>
	explaining(callee, { Call: () => Effect.failCause(cause) })
		.Call()
		.pipe(Effect.flip)

const sentence = (callee: Callee, error: unknown) =>
	Effect.map(failure(callee, Cause.fail(error)), (failed) =>
		failed instanceof Error ? failed.message : failed,
	)

it.effect('a call says who could not be reached', () =>
	Effect.gen(function* () {
		expect(yield* sentence('core', socketClosed('refused'))).toBe(CORE_OFF)
		expect(yield* sentence('backend', http('TransportError'))).toBe(BACKEND_OFF)
		expect(yield* sentence('backend', http('StatusCodeError'))).toBe(
			'Amberite ran into a problem. Try again in a moment.',
		)
	}),
)

it.effect('a Core that could not be opened for want of the backend blames the backend', () =>
	Effect.gen(function* () {
		const backendOff = yield* failure('backend', Cause.fail(http('TransportError')))
		expect(yield* sentence('core', socketClosed(backendOff))).toBe(BACKEND_OFF)
	}),
)

it.effect('a Core that is not let in says why, not that it is off', () =>
	Effect.gen(function* () {
		for (const refusal of [
			new CoreNotOnAccount({ coreId: 'home' }),
			new SignInRefused({ problem: 'clockWrong' }),
			new AccountLocked({ message: 'This account is locked.' }),
		])
			expect(yield* failure('core', Cause.fail(socketClosed(refusal)))).toMatchObject({
				unreached: false,
				message: refusal.message,
			})
	}),
)

it.effect('a refusal the RPC does not declare is a failure with its reason', () =>
	Effect.gen(function* () {
		const refusal = Cause.die('The server is running.')
		expect(yield* failure('core', refusal)).toMatchObject({
			_tag: 'RpcClientError',
			unreached: false,
			message: 'The server is running.',
		})
		expect(yield* failure('backend', Cause.die(new Error('D1_ERROR')))).toMatchObject({
			message: 'Amberite ran into a problem. Try again in a moment.',
		})
	}),
)

it.effect('an error the RPC declares, and an interrupt, stay as they are', () =>
	Effect.gen(function* () {
		const declared = { _tag: 'ServerBusy' }
		expect(yield* failure('core', Cause.fail(declared))).toBe(declared)
		const stopped = explaining('core', { Call: () => Effect.interrupt })
		expect(Exit.hasInterrupts(yield* Effect.exit(stopped.Call()))).toBe(true)
	}),
)

it.effect("a Core's feed that is refused fails, and our own keeps its defect", () =>
	Effect.gen(function* () {
		const feed = { Watch: () => Stream.concat(Stream.make(1), Stream.die('No such table')) }
		const read = (callee: Callee) =>
			Effect.exit(Stream.runCollect(explaining(callee, feed).Watch()))
		expect(Exit.hasFails(yield* read('core'))).toBe(true)
		expect(Exit.hasDies(yield* read('app'))).toBe(true)
	}),
)
