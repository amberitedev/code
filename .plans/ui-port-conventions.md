# UI port conventions

How a Vue unit becomes Effect UI. The reference slice is the Servers page empty state:
`apps/app-ui/src/features/servers/core-servers.ts` and what it imports. When this file and the slice
disagree, the slice is right and this file is a bug. `apps/app-ui/PORTING.md` covers the parity loop;
the effect-ui primer covers the framework.

Every rule has a **why**. The goal is parity: the same DOM, CSS, requests and storage as the old UI.

## 1. Components

### Files

| Old | New |
|---|---|
| `apps/app-frontend/src/a/b.vue` | `apps/app-ui/src/a/b.ts` (+ `b.css` if it had `<style>`) |
| `packages/ui/src/a/B.vue` | `packages/effect-ui/src/a/B.ts` (+ `B.css`) |
| `*.ts` composable | same path, same name |
| `App.vue` | `apps/app-ui/src/app.ts` (the one rename: it predates this doc) |

Import across packages without `.ts` (`@amberite/effect-ui/components/base/EmptyState`): the
package `exports` map adds it. Inside a package, relative with `.ts`.
**Why:** one old path, one new path. Anyone can find the port of a file, and the inventory maps 1:1.

### View function or component

A unit with no state of its own (no `ref`, query, watcher, lifecycle hook) is a **view function**:
`(h, props) => builder`, returning its root element builder. Everything else is `Html.component`.

```ts
// packages/effect-ui/src/components/base/EmptyState.ts
export const EmptyState = <M, R = never>(h: Html.H<M>, { type, heading, description, actions }: {...}) =>
  h.div.class('mx-auto flex max-w-full flex-col items-center p-6 text-center').children(...)
```

**Why:** view functions cost nothing (no instance, no keying), and returning the root builder gives
Vue's attribute fallthrough for free: the caller writes `Button(h, {...}).on('click', Msg.X()).class('w-full')`
exactly where the template wrote `<Button class="w-full" @click="x">`.

### Mapping

| Vue | Effect UI |
|---|---|
| `defineProps` | view fn: second param, `readonly` fields with defaults in the destructure. Component: `props: Schema.Struct` |
| `emit('x')` | view fn: caller chains `.on(...)` on the returned root, or a `onX: Msg` option for an inner element. Component: `events` + `$.emit`, parent `onEmit` (a record handling every event, or `(event) => Msg \| undefined`) |
| `@click.prevent` / `.stop` | `.on('click', Msg, { preventDefault: true })`. Only the innermost handler runs; payloads are plain data (`({ value }) => ...`, pointer `{ x, y, button }`), not DOM events |
| default / named slots | view fn: options typed `View.Content<M, R> \| string` (one node) or `View.Children<M, R>` (list). Component: `slots: ['body', ...]`, placed with `h.slots.body`, filled with the caller's `h` |
| scoped slot, slot fallback, `$attrs` on an inner element | a headless component (`parts`) the caller draws, as `Transition` does |
| `$slots.x` check | view fn: `option !== undefined`. Component: a boolean prop (`hasActions` on NewModal) |
| `v-model` | view fn: `value` option + `onInput: (value) => Msg` option. Stateful control: a prop plus an `onEmit` event. The owner keeps the value in its Model |
| `defineExpose` / `ref` to a child | gone. State the parent needs moves up into the parent's Model and goes down as props (`open: true` instead of `modal.show()`); answers come back as events. DOM ops: `Html.ref` + `HtmlCommand.focus/scrollIntoView/measure` |
| `computed` | a `const` in `view` (or `update`). Heavy rows: `h.lazy` |
| `watch` / `watchEffect` | query `onChange`, the message that caused the change, or `subscriptions` |
| `onMounted` work | `init` returning `$.set(model).run(Command)` |
| `onMounted` DOM / `onUnmounted` | `Mount` (section 6); Commands and Subscriptions stop with the instance |
| `setTimeout` | `Command.make(name, {}, () => Effect.sleep(...).pipe(Effect.as(Msg.X())))` (see `WaitForAnswer`) |
| `v-if` / `v-else-if` | `cond ? a : b`, `cond && a` |
| `v-for` | `.map((x) => h.li.key(x.id)...)` |
| `v-show` | `.style({ display: shown ? undefined : 'none' })`. Vue wrote `style="display: none;"`, so match that, not `hidden` |
| `v-html` | `Markdown` for markdown; otherwise unported, ask |
| `<component :is>` | a const record of view functions, indexed (`ILLUSTRATIONS[type](h)` in EmptyState) |
| `KeepAlive` | `Component.child` bound children |
| `Suspense` | `AsyncResult.match` on the query, or `Component.lazy` with `fallback` |
| icon `<PlusIcon />` | `import PlusIcon from '@modrinth/assets/icons/plus.svg?view'`, then `PlusIcon(h).class('size-5')` |
| text `<X /> New server` | `' New server '`: copy the whitespace Vue's compiler kept (read it from the old capture) |

**Why** for `defineExpose`: Effect UI has no handle to a child instance. A parent cannot message a
child, so imperative child APIs become data. `ChooseCoreModal.pick()` became
`ChooseCoreModal(h, { props: { picking }, onEmit: { Picked: ({ core }) => ... } })`, and `modal.show()`
became NewModal's `open` prop. A props change sends no message: a child that must act on one keys a
Subscription on it (`Subscription.make('open', props.open, ...)` in NewModal).

An `Html.component` has no `.class()` fallthrough: the caller can't style its root. Take a `class`
prop, or keep the unit a view function. A view function that only formats text takes `intl` as an
option (`IntlFormatted`) rather than becoming a component to read `I18n`.

**Transitions.** `<Transition>` and `<TransitionGroup>` are `Transition` and `TransitionGroup` from
`effect-ui/src/transition.ts`, with Vue's classes and frame timing:
`Transition(h, { props: { name: 'fade' }, view: (t) => t.el(open && h.div...) })`. Key the elements it
swaps as Vue keyed them.

**Teleports and modals.** `<Teleport to>` is the `Teleport` Mount (`effect-ui/src/teleport.ts`) on a
`<span hidden>` anchor: the anchor's children show at the end of the target, between two empty text
nodes as Vue 3.5 marks them, and come back into the anchor when it goes. A modal is
`NewModal(h, { props: { open, header }, onEmit: { Hide, AfterHide }, slots: { body } })`. The parent
owns `open` and sets it false on `Hide`; NewModal stays on the page for its 300 ms leave.

Messages are `UiSchema.TaggedEnum`, past tense (`ClickedNewServer`, `WaitedForAnswer`).

### Styles

A `<style scoped>` block becomes a sibling `.css` file imported by the `.ts`, keeping the **old scope
id**. Every element the component renders gets the attribute.

```css
/* LoadingBar.css */
.modrinth-loading-bar[data-v-a0278a6a] { ... }
@keyframes modrinth-loading-bar-fill-a0278a6a { ... }
```
```ts
h.div.attr('data-v-a0278a6a', '').class('modrinth-loading-bar', active && 'active')
```

- Find the id: `node apps/app-ui/parity/scoped-css.ts .your-class` prints the old build's rules for
  it. Then `node apps/app-ui/parity/scoped-css.ts data-v-<id>` prints the whole component's compiled
  CSS, which can be the `.css` file verbatim (`NewModal.css`).
- The id hashes the file path and its source, so an upstream edit to a ported `.vue` changes it: a
  tripwire. After an upstream merge, re-port the units whose ids changed.
- `:deep(.x)` becomes `[data-v-id] .x`. Scoped keyframes get the `-<id>` suffix Vue gave them.
- Vue also put a scoped parent's id on a child component's root. When the parent's CSS targets
  that root, add the parent's attribute too.
- Unscoped `<style>` copies as is (`EmptyState.css`).
- Tailwind class strings are copied **verbatim** from the template (Tailwind 3.4, the old preset).

**Why:** the harness compares computed styles and `animation-name`. Keeping Vue's id keeps
specificity, cascade order and keyframe names identical, with no translation step to get wrong.

## 2. Context, provide/inject, composables

| Old | New | Example |
|---|---|---|
| app-wide reactive value (`provide` at App, `useStorage`, `createGlobalState`) | `UiAtom.share(Atom.make(x).pipe(Atom.keepAlive), { name })`, read with `reads: { x: Key }`, written with `Key.set(v)` (a Command) | `I18n`, `CoreSocketsKey`, `ModalCount` |
| app-wide state with several writers (a manager class) | a reducer atom: `Atom.writable((get) => get(state), (ctx, change) => ctx.set(state, apply(ctx.get(state), change)))`, written with `Key.set(Change.X(...))`. A write never races a stale `$.reads` | `Notifications` |
| `watch` on an injected value | `reads: { x: { owner: Key, onChange: (value) => Msg } }`. Not called for the first value, and `init` can't see `reads`: read `$.reads` in the first `update` | `NotificationPanel` |
| app-wide service (`injectModrinthClient`) | `Context.Service` or `Query/Command.Service`, provided at the root | `Cores`, `ListCores` |
| app-wide action (`addNotification`, `handleError`, `openSettings`) | fire-and-forget `Command.Service` declared in `effect-ui/src/providers/`, layer at the app-ui root (below) | `AddNotification` |
| a call that waits on a root modal (`confirmEula`, `requestModrinthAuth`, `openAddCore`, `pickFile`) | `makeQuestion` plus a `Command.Service` with `success` (below) | `providers/question.ts` |
| `router.push` from anywhere | `Router.push`, already a Command (section 5) | |
| subtree-scoped provide/inject | owner component with `shares`, readers with `reads`, `$.send(Owner, msg)` | |
| composable with no state | plain function in a module | `serverNames()` |
| composable with per-component state | fields in the caller's Model + a message | `useGhostReveal` → `hadGhosts` |

### `Command.make` or `Command.Service`

- `Command.make(name, { args }, body)`: local work that needs only framework services (the query
  cache, `Scope`, refs): a timer, `X.invalidate()`, a clipboard write. It sits next to its
  component, declares nothing to the cache, and can't be faked.
- `Command.Service`: everything else. I/O, an app service, a cache declaration (`invalidates`,
  `optimistic`, `writes`), or an action effect-ui declares and app-ui implements. Tests fake it
  with `X.toLayer(fn)`.

**Why:** a `make` body that reaches another service doesn't compile, so the split is enforced.

### Global actions

**Fire and forget.** No `success`, so the Command is silent and the caller needs no message:

```ts
// effect-ui/src/providers/web-notifications.ts: the contract, no layer
export class AddNotification extends Command.Service<AddNotification>()(
  'ui/notifications/AddNotification', { args: NotificationInput }) {}

// app-ui/src/providers/app-notifications.ts: AppNotificationsLive writes the window's atom

// any update: addNotification({...}) and handleError(e)
$.run(AddNotification.make({ title: 'Could not create the server', text, type: 'error' }))
$.run(AddNotification.make(errorNotification(e)))
```

`NotificationPanel` (`effect-ui/src/components/nav/`) reads `Notifications` and closes each
notification on its own timer. The shell renders it where `App.vue` did.

**Request and response.** The old App called a method on a root modal's ref. Now the asker's
Command waits on a shared value the root modal reads and answers:

```ts
// effect-ui/src/providers/server-eula.ts
export const serverEula = makeQuestion<string, boolean>('ServerEula', false) // false: dismissed
export class AskServerEula extends Command.Service<AskServerEula>()('ui/AskServerEula', {
  args: { url: Schema.String }, success: Schema.Boolean,
}) {
  static readonly layer = this.toLayer(Effect.map(serverEula.asker, (ask) => ({ url }) => ask(url)))
}

// caller
$.run(AskServerEula.make({ url }).pipe(Command.map((accepted) => Msg.AnsweredEula({ accepted }))))

// the root's modal: reads: { eula: serverEula.Key }, open while h.reads.eula._tag === 'Asking'
Accepted: ($) => $.run(serverEula.answer($.reads.eula, true)),
Closed: ($) => $.run(serverEula.answer($.reads.eula, false)),
```

- A second question dismisses the open one with the `dismissed` answer, as `settle(false)` did.
- An asker that unmounts interrupts its Command, which takes the question back and closes the
  modal. The old promise was left pending. A flow that must outlive its page asks from an ancestor.
- The question's state is plain data, so a `Story` drives the modal with `.shared(serverEula.Key, ...)`.

**Why** a Command, not an injected object: the action is in the caller's type, a test swaps one
layer, and `update` stays pure.

### Layers per feature

A feature's Query and Command services merge in `apps/app-ui/src/features/<area>/layers.ts`, and
`app.ts` merges the features. Platform services (`Cores`, `Backend`, `Local`) stay in `app.ts`,
provided once underneath all of them:

```ts
// features/servers/layers.ts
export const ServersLayers = Layer.mergeAll(ListServers.layer, CreateServer.layer)

// app.ts: adding a feature adds one entry
Layer.mergeAll(GetAuthLive, AppNotificationsLive, CoresLayers, ServersLayers).pipe(
  Layer.provideMerge(Cores.layer), Layer.provideMerge(Backend.layer), ...)
```

Components don't `Component.provide` app services themselves, so a test gives fakes to the bare
component.

**Capability pattern.** `effect-ui` must not import `client-runtime`, so effect-ui declares what it
needs as a service with **no layer**, and app-ui provides the layer at the root:

```ts
// effect-ui/src/providers/auth.ts: the contract
export class GetAuth extends Query.Service<GetAuth>()('ui/auth/GetAuth', { success: ..., staleTime: 'Infinity' }) {}

// app-ui/src/providers/setup/auth.ts: the implementation
export const GetAuthLive = GetAuth.toLayer(Effect.map(Local, (local) => () => ...))

// app-ui/src/app.ts
App.pipe(Component.provide(Layer.mergeAll(GetAuthLive, ...).pipe(Layer.provideMerge(Local.layer), ...)))
```

**Why:** a component's requirements are in its type, so a missing provider is a compile error at
`BrowserHost.mount`, not a runtime `inject` failure. Tests swap the layer.

Stateful services (sockets, caches) are provided **once, at the root**. Layers are memoized per
environment, so a second `Component.provide(X.layer)` below would build a second instance.

## 3. Data: vue-query to Query and Command

### Reading

| vue-query | Effect UI |
|---|---|
| `useQuery({ queryKey, queryFn })` | `class X extends Query.Service<X>()('area/X', { args?, success, error, staleTime }) {}` + `static layer = this.toLayer(...)`, used as `queries: { x: { query: X, args: () => ({}) } }` |
| `queryKey: ['servers', id]` | the service name plus its args. One service per key shape |
| reactive key (`computed` in the key) | `args: ({ model, props, reads }) => ({ id: props.id })`, re-run after every update |
| `enabled: false` / `enabled: computed(...)` | `args` returns `undefined` (`queryMany`: `[]`). A disabled entry reads `Initial` with `waiting: false` |
| `staleTime: 30_000` / `Infinity` | `staleTime: '30 seconds'` / `'Infinity'` (required: write the old value, vue-query's default was 0) |
| `gcTime` default 5 min / `gcTime: Infinity` | `idleTimeToLive`: leave the default / `idleTimeToLive: 'Infinity'` |
| `networkMode: 'always'` | drop it: the cache never pauses offline |
| default `retry` | fetcher `queryOn(host, endpoint)` / `queryOnCore`, or wrap with `retryQuery()` (3 more tries, 1, 2, 4 s; capped 30 s) |
| `retry: false` | plain `callOn` or `queryOn(..., { retry: false })` |
| `refetchInterval: 30_000` | `refetchInterval: '30 seconds'` (a Duration; a bare number under 1000 is refused), or `(result, args) => Duration \| undefined` |
| `refetchInterval: managed ? 30_000 : undefined` | put the flag in `args` and use the function form |
| `refetchOnWindowFocus: false` / `refetchOnReconnect: false` | no per-query switch. With `staleTime: 'Infinity'` nothing refetches; otherwise accept the refetch of a stale, watched entry |
| refetch on window focus | `Query.Visibility`, which `BrowserHost` feeds from `document.visibilityState` |
| `refetchOnMount: 'always'` | `init` runs a `Command.make` whose body is `X.invalidate(args)` |
| `placeholderData: keepPreviousData` / `(prev) => prev` | the default: on new args the last success stays, with `waiting: true` |
| `placeholderData: someValue` | a view fallback: `Option.getOrElse(AsyncResult.value(r), () => someValue)` |
| `select` | compute in the view (`h.lazy` when it's costly) |
| `useQueries` | `queries: { x: { queryMany: X, args: () => ids.map((id) => ({ id })) } }`, an array of `{ args, result, patched }` |
| `useInfiniteQuery` | `Query.InfiniteService` (`page`, `items`, `key`, `cursor`, `next`); `h.queries.x` is `{ items, pages, more }`, driven by `$.loadMore('x')` / `$.reset('x')` |
| `data` | `AsyncResult.value(r)`: an `Option`, which keeps the last success through a failure |
| `isPending` | `AsyncResult.isInitial(r)` |
| `isLoading` | `AsyncResult.isInitial(r) && r.waiting` |
| `isFetching`, `useIsFetching` | `r.waiting` (on each entry the component reads) |
| `isSuccess` / `isError`, `error` | `AsyncResult.isSuccess` / `AsyncResult.isFailure`, `AsyncResult.error(r)` |

### Writing

| vue-query | Effect UI |
|---|---|
| `useMutation` | `Command.Service` whose layer uses `callOn` (never retries, as mutations didn't) |
| `mutation.isPending` | `h.isRunning(CreateServer)` |
| `onSuccess` / `onError` | the caller's `Command.match({ onSuccess, onFailure })`, or `Effect.match` in the body |
| `onSettled: invalidateQueries` | `invalidates: () => [ServersTag]` (runs on success and failure) |
| `await invalidateQueries(...)` before going on | `Command.afterRefetch('5 seconds')` on the Command |
| key prefix invalidation (`['servers']`) | `tags: [ServersTag]` on each query, `Query.Tag('servers')` |
| `invalidateQueries()` with no key | one shared `Query.Tag` on every query it should reach |
| `refetch()` | a Command whose body is `X.invalidate()` (`RetryCores`) |
| `removeQueries` | `X.invalidate(args)`: there is no remove |
| `setQueryData(key, result)` after a write | `writes: (result, args) => [X.set(args, result)]` |
| `onMutate` + `cancelQueries` + `getQueryData` + rollback | `optimistic: (args) => [X.patch(key, (current) => next)]` |
| `setQueryData(key, (old) => ...)` | an `optimistic` patch; if it needs the answer, the body returns the whole next value (read with `X.peek`) and `writes` sets it |
| `getQueryData` | `h.queries.x` in a component, `X.peek(args)` in Effect code (never fetches) |
| `fetchQuery` / `ensureQueryData` | `X.get(args)` (forced: `X.invalidate(args)`, then `X.get(args)`) |
| `prefetchQuery` | `X.prefetch(args)` |
| `setQueryData` from a socket event | a `Query.StreamService` built with `followEvents` (below) |

```ts
// an optimistic patch: shown at once, dropped on failure, then the entry refetches
class RenameServer extends Command.Service<RenameServer>()('servers/RenameServer', {
  args: { core: CoreId, id: ServerId, name: Schema.String },
  error: ApiCallError,
  optimistic: ({ core, id, name }) => [
    ListServers.patch({ core }, (servers) => servers.map((s) => (s.id === id ? { ...s, name } : s))),
  ],
}) {}
```

- `X.set` is a write: it exists only for `writes`, never in a body or a view. `StreamService` and
  `InfiniteService` have no `set`.
- A live patch holds back refetches of its entry, so `cancelQueries` has no counterpart.
- Patches are re-applied over every refetch until the Command ends: set values, don't add to counts.
- `success: wire<T>()` types a contract answer without decoding it, as the old client did. Errors
  are `ApiCallError` from `@amberite/shared/errors`.

**Socket events.** Old handlers called `setQueryData` on an event. The query now owns the
stream, so no handler can write a stale value:

```ts
// client-runtime/src/follow.ts: listen, fetch, then fold each event into the last value
export class ListServers extends Query.StreamService<ListServers>()('servers/ListServers', {
  args: { core: CoreId }, success: wire<ReadonlyArray<Server>>(), error: ApiCallError,
}) {
  static readonly layer = this.toLayer(Effect.map(Cores, (cores) => ({ core }) =>
    followEvents(cores.call(core, listServers), cores.events(core, 'server'), (servers, event) =>
      event.type === 'power_state'
        ? Effect.succeed(servers.map((s) => (s.id === event.id ? { ...s, power: event.state } : s)))
        : cores.call(core, listServers)))) // an event too big to fold: fetch again
}
```

- It listens before it fetches, so an event during the fetch is applied after it, not lost.
- A step may refetch, or `invalidate` another query.
- While its stream is open the entry is fresh: no `staleTime`, no `refetchInterval`, no focus
  refetch. `invalidate` restarts the stream. Commands on it use `optimistic` or `invalidates`.

**Why** retry lives in the fetcher: Effect UI's cache never retries. Putting vue-query's default in
`queryOn` keeps request counts and error timing identical, and keeps `retry: false` explicit.

### Behaviour differences

- **New args keep the old value.** vue-query showed `undefined` for a new key; Effect UI keeps the
  last success. Set `dropPrevious: true` on every entry whose args change, unless the old query used
  `keepPreviousData` or `placeholderData: (prev) => prev`.
- **One refetch per stale entry.** vue-query refetched a stale query for every new observer; Effect
  UI refetches on the first watcher only. Keep it: it sends fewer requests, and window states don't
  fail on a missing GET.
- **A failed refetch keeps the data.** `AsyncResult.value` still returns the last success, as `data`
  did. Check `AsyncResult.isFailure` before showing an error over it.
- **`refetchOnMount: 'always'` can send two requests.** `X.invalidate` restarts a fetch already in
  flight. Use it only where the old query did.
- **Window focus.** The old App refetched on Tauri window focus (`focusManager` in `main.js`). The
  root's `Query.Visibility` override covers it (track A).

## 4. i18n

Same message ids, same Crowdin JSON, same output for en-US (tested against the real vue-i18n
compiler in `effect-ui/src/composables/i18n.test.ts`).

```ts
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'

const messages = defineMessages({ title: { id: 'servers.title', defaultMessage: 'Servers' } })

Html.component({ ..., reads: { intl: I18n } }).make({
  view: (h) => h.h1(h.reads.intl.formatMessage(messages.title)),
})
```

- `<IntlFormatted>` is `IntlFormatted(h, { intl: h.reads.intl, messageId, values, tags: { b: (chunks) => h.strong.children(chunks) } })`.
- `commonMessages` and friends port as data, ids unchanged.
- The catalogs stay where Crowdin syncs them (`apps/app-frontend/src/locales`, `packages/ui/src/locales`);
  `apps/app-ui/src/i18n.ts` reads them. Switching language: `$.run(LoadLocale.make({ locale }))`, then
  `I18n.set(intl)` on the result.

**Why** a shared atom: every component reads one value, a language switch re-renders readers and
nothing else, and tests give it with `.shared(I18n, makeVIntl('en-US', {}))`.

## 5. Routing

- `apps/app-ui/src/routes.ts` holds every route of the old `routes.js`, and `app.ts`'s `AppRoute.match`
  has a case for each, `null` with a `// PORT:` naming the old page. Porting a page changes its one line
  to a `Component.lazy` page, as `ServersPage` is: each page is its own chunk, as each was a lazy route,
  so only its `import()` may name the page module.
- The root holds the route in its Model and follows `Router.subscription`. Pages get params as props.
- Nested layout routes (Instance, ServerManage, Project) are flat variants: `InstanceWorlds`,
  `InstanceFiles`, .... The page renders the layout keyed by the parent's id, so switching tabs keeps
  the layout's state.
- An optional param (`/user/:user/:projectType?`) is two routes (`User`, `UserProjects`).
- Legacy redirects (`/mod/:id/...` to `/project/:id/...`) are `Route.redirect`s in the union.
- Trailing slashes match vue-router: a URL keeps the slash it was written with, and a route declared
  with one (`SLASHED`, today only `Servers`: `/hosting/manage/`) prints with it.
- | vue-router | Effect UI |
  |---|---|
  | `<RouterLink :to>`, `router.resolve` | `h.a.attr('href', AppRoute.X.href(...))`, never hand-built strings |
  | `router.push` / `router.replace` | `$.run(Router.push(route))` / `Router.replace` |
  | `useRoute()` outside a page | `Router.currentRoute` |
  | `route.query` writes | `Router.patchSearch` |
  | `onBeforeRouteLeave` | `Router.blocked` |
  | active link class (`router-link-active`) | compare `model.route._tag` in the view and add the class |
  | `meta.saveScroll` / `manualScroll` | `// PORT:`; vue-router's `vue-router:scroll` session key is still written by `main.ts` |
- `BrowserRouter.layer({ routes, announce: false, focus: false })`: vue-router did neither, and the
  live region is a body child the page judge sees.
- `#local=` is read and stripped by `Local.layer` (client-runtime). The Router never sees a route in it.

**The root.** `main.ts` mounts `App` on `body` with `Renderer.mount`, and `App` renders `#app` with
App.vue's roots inside, so a body teleport and the delegated events land where Vue's did. In the
native window `main.ts` replaces `Query.Visibility` with Tauri's window focus, as the old App's
`focusManager` did.

## 6. Imperative widgets

A third-party widget on an element is a module-level `Mount`. Args are data, compared by value;
changes arrive on `changes`; cleanup is `acquireRelease`.

```ts
// apps/app-ui/src/directives/overlayScrollbars.ts (v-overlay-scrollbars)
export const OverlayScrollbarsMount = Mount.make('OverlayScrollbars',
  { args: { options: Schema.optional(Options), self: Schema.optional(Schema.Boolean) } },
  (element: HTMLElement, { options, self }, changes) => Effect.gen(function* () {
    const instance = yield* Effect.acquireRelease(Effect.sync(() => OverlayScrollbars(...)), (i) => Effect.sync(() => i.destroy()))
    yield* Stream.runForEach(changes, (next) => Effect.sync(() => instance.options(mergeOptions(next.options))))
    return Component.noop
  }))

// use
h.div.onMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
```

A widget that reports back uses `Mount.makeStream` (NewModal's `ModalWindow` emits its own messages).
An element takes one Mount, and a `beforeCommit: true` body can't require services or a Scope: hold
a resource with `Effect.never.pipe(Effect.ensuring(...))`, as `Teleport` does. Element methods
(`focus`, `scrollIntoView`) are `Html.ref` + `HtmlCommand`, never a raw element outside a Mount.
Directives (`v-tooltip`, `v-overlay-scrollbars`) live in `apps/app-ui/src/directives/` or
`packages/effect-ui/src/directives/`, one Mount each. A Mount writes a shared atom through
`AtomRegistry.AtomRegistry`, as `ModalWindow` keeps `ModalCount` in step with the modal stack.

Port layout side effects even when they look cosmetic. Chromium recomputes `:hover` only after a
layout, and the old App got one when a modal opened only because `NotificationPanel` dropped
`has-sidebar`. Without it, the button under the cursor kept its hover under the overlay.

## 7. Per-unit workflow

Each unit works in its own git worktree, on its own branch from `feat/port-app-ui-effect`.

1. **States.** Find the old unit's looks: `node apps/app-ui/parity/run.ts --scrape <state> --budget 10`.
   Add page states (`area: 'page'`) to `apps/app-ui/parity/states/<feature>.ts`, one per look.
2. **World.** Own `apps/app-ui/parity/fake/worlds/<feature>.ts`, spread from `default.ts` (`two-cores.ts`).
3. **Port** with the rules above. Unported dependencies get a `// PORT: <old path>` comment at the call
   site and a no-op message or placeholder, so the owning unit finds them with one grep.
4. **Check** your files only:
   - `vp run typecheck` in each package you touched
   - `vp fmt <your files>`, `vp lint <your files>`
   - `vp test run <your test files>`; new test globs go in the root `vite.config.ts` unit project
   - `node apps/app-ui/parity/run.ts <your states>`
5. **Land.** Commit on your branch, rebase onto `feat/port-app-ui-effect`, rerun your states, and report
   the SHA with the results.
6. **Done** means: every state you added passes, typecheck and lint are clean, no `any`, and
   remaining gaps are `// PORT:` markers listed in your report.

Collisions:

- Edit **only the files your unit maps to**, plus your world and your `states/<feature>.ts`.
  A shared file you need (`app.ts`, `routes.ts`, a base component) gets one small, additive edit: a
  page is one line in `app.ts`'s match. Never reformat or reorder someone else's code.
- A base component another unit owns but has not landed: port the piece you need under its real path
  only if nobody claimed it; otherwise leave a `// PORT:` marker.
- Never run repo-wide checks, never start your own browser, never kill a process by name.
- Edit files with the Edit tool or a heredoc. Do not rewrite source through Python or `sed` replacements
  with escapes: they have silently corrupted `\u0000` and backticks.

## Open questions

1. **vue-i18n compile errors threw**; the port shows the raw message. Only reachable with a broken
   translation.
2. **Accessibility.** `announce: false, focus: false` copy vue-router. Turn them on after parity?
3. **`#local=` stripping** uses a raw `history.replaceState` inside `Local.layer`, after the Router read
   the URL. Harmless today (path unchanged); reading it in `main.ts` before mount would be cleaner.
