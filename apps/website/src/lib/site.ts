/** Where this build is served, with no trailing slash. `.env.production` sets it. */
export const origin = import.meta.env.VITE_SITE ?? 'http://localhost:4321'
