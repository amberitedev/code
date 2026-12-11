import type { LocalEvent } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { Stream } from 'effect'

/**
 * The payloads of one type of the App's events, for a Subscription:
 * `Subscription.make('instances', useAppEvent('instance').pipe(Stream.map(...)))`. Listening ends
 * with the Subscription, as the old handler's did with its scope.
 */
export const useAppEvent = <Type extends LocalEvent['type']>(type: Type) =>
	Stream.unwrap(Local.useSync((local) => local.events.on(type)))
