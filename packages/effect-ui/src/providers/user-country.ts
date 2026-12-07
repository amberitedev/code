import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

/** The user's ISO country code. Defaults to `'US'` until resolved. */
export const userCountryAtom = Atom.make('US').pipe(Atom.keepAlive)

/** Shared user country code (`provideUserCountry` / `injectUserCountry` / `useUserCountry`). */
export const UserCountry = UiAtom.share(userCountryAtom, { name: 'UserCountry' })
