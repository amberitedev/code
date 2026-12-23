# Website

The landing page, the App and Core pages, and the pages links open. It is Effect UI, built to plain
files and served by Cloudflare with no Worker code, so a visit costs no request.

`vp run dev` here runs it locally, with sample releases. `vp run deploy` publishes it, signed in with
`vp exec wrangler login`; the `Website deploy` workflow runs it on a push to main.
`.env.production` holds the site's address, which is where the install command on the page gets its
host: change it there when the domain moves.

## How a page is made

`src/entry.server.ts` lists the pages, and the build turns each into an HTML file that reads in full
on its own. `src/entry.client.ts` then takes the page over in the browser. A new page needs its route
in `src/routes.ts` and its address in that list.

The website depends on none of our packages. The deploy then installs only what the site uses, with
no rsfx and no Rust: the contracts would bring in both.

## Releases

A page names the newest stable App and Core release and links straight to its files on GitHub.
`src/lib/github.ts` reads them when the site is built, so a new release shows after the next
deploy, which the workflow runs after a release of either. Only a production build reads GitHub, and
it fails rather than publish without the list; set `GITHUB_TOKEN` if GitHub limits the request.
Every other build uses the sample releases in the same file.

## Addresses that are not a page

- `/install` is `apps/core/scripts/install.sh` (`vite.config.ts`), for `curl -fsSL <site>/install | sh`.
- `/approve/<code>` leads to `/approve?code=<code>` (`public/_redirects`), so one built page serves
  every code. It hands the code to the App as `amberite://approve/<code>`.
