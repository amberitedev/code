import {
	UserCountry as UserCountryKey,
	userCountryAtom,
} from '@amberite/effect-ui/providers/user-country'

export { userCountryAtom, UserCountryKey }

// PORT: the setup's geoip lookup (`client.labrinth.geoip.getCountry()`), which set this atom and
// ignored failures. Labrinth has no client-runtime path yet.
