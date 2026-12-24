import { InvalidInput } from '@amberite/contracts/backend'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'

/** Bytes that go beside an answer's JSON, straight from R2. */
export type Attachment = { readonly body: ReadableStream; readonly size: number }

export type CallAttachments = { received?: Uint8Array; sent?: Attachment }

/**
 * What a call carries beside its JSON, both ways (`@amberite/contracts/backend`). `rpc.ts` gives
 * each call its own.
 */
export const Attachments = Context.Reference<CallAttachments>('Attachments', {
	defaultValue: () => ({}),
})

/** The bytes the call came with. */
export const received = Effect.flatMap(Attachments, ({ received }) =>
	received
		? Effect.succeed(received)
		: Effect.fail(new InvalidInput({ message: 'The call has no attachment' })),
)

/** Sends `attachment` with the call's answer. */
export const attach = (attachment: Attachment) =>
	Effect.map(Attachments, (attachments) => {
		attachments.sent = attachment
	})
