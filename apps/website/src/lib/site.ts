/** Where this build is served, with no trailing slash: `astro build --site <url>`. */
export const origin = (import.meta.env.SITE ?? 'http://localhost:4321').replace(/\/$/, '')
