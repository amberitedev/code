# Website

The landing page, the App and Core pages, and the pages links open. It is Astro, built to plain
files and served by Cloudflare with no Worker code, so a visit costs no request.

`pnpm dev` runs it locally. `pnpm run deploy:dev` and `pnpm run deploy` publish the `dev` and
`production` environments of `wrangler.jsonc`, signed in with `pnpm exec wrangler login`; the
`Website deploy` workflow runs both on a push to main. Each script passes its environment's address
as `--site`, which is where the install command on the page gets its host: change it there when
the domain moves.

## Releases

A page names the newest stable App and Core release and links straight to its files on GitHub.
`src/lib/releases.ts` reads them when the site is built, so a new release shows after the next
deploy, which the workflow runs after a release of either. Only a production build reads GitHub, and
it fails rather than publish without the list; set `GITHUB_TOKEN` if GitHub limits the request.
Every other build uses the sample releases in the same file.

## Routes that are not a page

- `/install` is `apps/core/scripts/install.sh` (`src/pages/install.ts`), for `curl -fsSL <site>/install | sh`.
- `/approve/<code>` is `approve.astro` for any code (`public/_redirects`). The page reads the
  code from the address and hands it to the App as `amberite://approve/<code>`.
