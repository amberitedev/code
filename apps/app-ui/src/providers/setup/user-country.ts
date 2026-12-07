import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export const userCountryAtom = Atom.make('US').pipe(Atom.keepAlive)

/** `injectUserCountry()`. "US" until the country is known. */
// PORT: packages/effect-ui `UserCountry` (UB04, `provideUserCountry`), which also feeds the
// markdown renderer's country resolver.
export const UserCountryKey = UiAtom.share(userCountryAtom, { name: 'UserCountry' })

// PORT: the setup's geoip lookup (`client.labrinth.geoip.getCountry()`), which set this atom and
// ignored failures. Labrinth has no client-runtime path yet.
