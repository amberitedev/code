import { Desktop } from '@amberite/client-runtime/desktop'
import type { OpenRequest } from '@amberite/contracts/host'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

type Of<Tag extends OpenRequest['_tag']> = Extract<OpenRequest, { readonly _tag: Tag }>

const isOneOf =
	<Tag extends OpenRequest['_tag']>(tags: ReadonlyArray<Tag>) =>
	(request: OpenRequest): request is Of<Tag> =>
		tags.some((tag) => tag === request._tag)

/**
 * The links and files the App was asked to open, of these kinds, as this window takes them. The
 * host hands each one to the first taker only, so a reload or a second window never acts on it
 * twice. The feature that acts on a kind takes it.
 */
export const takeOpenRequests = <Tag extends OpenRequest['_tag']>(tags: ReadonlyArray<Tag>) => {
	const wanted = isOneOf(tags)
	return Stream.unwrap(
		Effect.map(Desktop, (desktop) =>
			desktop.WatchOpenRequests().pipe(
				Stream.flatMap((pending) => Stream.fromIterable(pending)),
				Stream.mapEffect(({ id, request }) =>
					wanted(request)
						? Effect.map(desktop.TakeOpenRequest({ id }), (taken) => (taken ? [request] : []))
						: Effect.succeed([]),
				),
				Stream.flatMap((taken) => Stream.fromIterable(taken)),
			),
		),
	).pipe(
		Stream.catchCause((cause) =>
			Stream.fromEffect(Effect.logWarning('Stopped following opened links', cause)).pipe(
				Stream.drain,
			),
		),
	)
}
