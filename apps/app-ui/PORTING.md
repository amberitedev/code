# Porting a page to the Effect UI

The old Vue App (`apps/app-frontend`, with `packages/ui`) is the answer key. A ported page looks
the same and behaves the same. Pixel-identical is not the goal: spacing and colors may snap to
the Tailwind theme, but a user should not be able to tell which App they are in. Read the old
code, never edit it.

## Where a page goes

- Every route starts as `NotPorted` in `App`'s `AppRoute.match` (`src/app.ts`). Porting a page
  replaces its case with a component from its own file in `src/pages/`, keyed by the path so a
  new path starts it fresh. `src/pages/not-ported.ts` shows the shape.
- Page state is the component's model and messages. Shared state (the theme, notifications, the
  modal stack) lives in an owner component: read it with `reads`, change it with `$.send`.
- Data comes from `packages/client-runtime`: queries for reads and commands for writes, over
  the clients it provides as Layers. A page provides the Layers it needs with
  `Component.provide`; `main.ts` gives only the platform.
- Looks come from `packages/effect-ui`. It never fetches or stores anything. Port a missing
  `packages/ui` component there before the page uses it, and test what it does, not how it looks.
- Icons and illustrations are `@modrinth/assets/icons/<name>.svg?view`, called like a view:
  `PlusIcon(h).class('size-5')`.
- Styles are Tailwind 4 classes on the old theme (`packages/effect-ui/src/styles/tailwind.css`).
  A scoped `<style>` block becomes classes, or plain CSS in a file next to the component when
  classes cannot say it.
- Keep translation message ids as they are.
- A `PORT:` comment marks something a later slice fills in. Remove it when you do.

## Checking against the old App

The port slices remove the REST routes the old App calls, so the old App on this branch stops
working. The reference is the old App at the tag `effect-port-reference`, the last
`refactor/effect` commit where it works, run from its own worktree and its own stack. Show both the
same fixture.

1. Make the reference worktree once, outside this checkout, and set it up:

   ```sh
   git fetch origin tag effect-port-reference
   git worktree add --detach ../amberite-reference effect-port-reference
   cd ../amberite-reference && vp run setup
   ```

2. Start its stack on a fixture as a background task, and wait for its `tab:` URLs:

   ```sh
   vp run dev <fixture> --hide-windows
   vp run status --wait
   ```

3. Start the new App on the same fixture from this checkout. Until the desktop App serves
   `apps/app-ui`, the new App runs in a plain browser tab with no host behind it, so it has no
   data yet: `vp dev --port <free port>` in `apps/app-ui`. Once the desktop App serves it, use
   this checkout's own stack and its `tab:` URL, as in step 2.

4. Open both at 1280×800 on the same route and compare: the page, its empty, loading and error
   states, hovers, menus and dialogs. Put the screenshots side by side in the PR.

5. Stop both stacks when you are done (stop the task, or `vp run down` in each checkout). Remove
   the reference worktree with `git worktree remove ../amberite-reference` once no slice needs it.
