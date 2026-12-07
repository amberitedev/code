import type { LocalEvent } from '@amberite/contracts/app'
import type { PayloadOf } from '@amberite/client-runtime/events'

// `injectAppEvents().on(type, handler)` is composables/use-app-event.ts `useAppEvent(type)`, a
// Stream over `Local`'s one event socket; `Stream.take(1)` is the old `once`.

export type AppEventType = LocalEvent['type']
export type AppEventPayload<Type extends AppEventType> = PayloadOf<LocalEvent, Type>
