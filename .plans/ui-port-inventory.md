# UI port inventory (A6)

Read-only inventory of the Vue app (`apps/app-frontend`) and the part of `packages/ui` it uses, for fanning the Effect UI port out to parallel agents. Generated from the real import graph (every `import`/`export from`/dynamic `import()` resolved; `@modrinth/ui` barrels followed to the defining file). Line counts are `wc -l`-style. Companion to `.plans/ui-port.md`.

## 0. Summary

| Measure | Value |
| --- | --- |
| Old app lines in scope | 66,541 (376 files, tests excluded) |
| Old `packages/ui` lines in scope | 101,796 (536 files, import closure of 333 symbols) |
| Units | 31 app + 48 ui batches = 79 |
| Waves | 4 (0: shared code + base components in 3 sub-waves, 1: shell + shared features, 2: pages, 3: root) |
| Riskiest | ROOT, A3 cluster, ui layouts (content/files/hosting), SHOT + canvas editor, SKIN + three.js |

Sections: 1 routes, 2 shell, 3 `packages/ui` (batches and all 333 symbols), 4 shared app code, 5 widgets, 6 translations, 7 fan-out and risks, Appendix A/B file lists.

Caveats: closure is file-granular (a symbol in a large file pulls the whole file); dynamic template-string imports and runtime component lookups by name would be missed (none found in routes or App.vue); `@modrinth/api-client` and `@modrinth/assets` stay upstream and are not in scope here.

## 1. Routes and pages

Source: `apps/app-frontend/src/routes.js` (199 lines, lazy `import()` per page, `createWebHistory`). Route `meta`: `manualScroll` on Home, `saveScroll` on Browse and Instance content, `renderMode: fixed` on Instance logs. A legacy redirect `/:projectType(mod|plugin|datapack|resourcepack|shader|modpack)/:id/:rest(.*)*` rewrites to `/project/:id/...`. `preloadRouteChunks` idle-loads every page (drop in the port).

"Closure" = every `src/**` file the route group imports transitively (route-to-route edges excluded). "Units" = the fan-out units in section 7 that own those files.

| Path | Route name | Page component | Lines | Group |
| --- | --- | --- | --- | --- |
| / | Home | `pages/Index.vue` | 138 | Home |
| /hosting/manage/ | Servers | `platform/adapters/hosting/servers-page.vue` | 18 | Servers |
| /hosting/manage/:id | ServerManage (layout) | `platform/adapters/hosting/manage/layout.vue` | 191 | ServerManage |
|   play | ServerManagePlay | `platform/adapters/hosting/manage/play-page.vue` | 11 | ServerManage |
|   (index) | ServerManageOverview | `platform/adapters/hosting/manage/overview-page.vue` | 7 | ServerManage |
|   content | ServerManageContent | `platform/adapters/hosting/manage/content-page.vue` | 7 | ServerManage |
|   files | ServerManageFiles | `platform/adapters/hosting/manage/files-page.vue` | 7 | ServerManage |
|   backups | ServerManageBackups | `platform/adapters/hosting/manage/backups-page.vue` | 9 | ServerManage |
|   access | ServerManageAccess | `platform/adapters/hosting/manage/access-page.vue` | 7 | ServerManage |
|   history | ServerManageHistory | `platform/adapters/hosting/manage/history-page.vue` | 80 | ServerManage |
| /browse/:projectType | Discover content | `platform/adapters/browse/browse-page.vue` | 1583 | Browse |
| /skins | Skin selector | `pages/Skins.vue` | 1356 | Skins |
| /screenshots | Screenshots | `pages/Screenshots.vue` | 29 | Screenshots |
| /user/:user/:projectType? | User | `pages/User.vue` | 412 | User |
| /project/:id | Project (layout) | `pages/project/Index.vue` | 1287 | Project |
|   (index) | Description | `pages/project/Description.vue` | 24 | Project |
|   versions | Versions | `pages/project/Versions.vue` | 246 | Project |
|   version/:version | Version | `pages/project/Version.vue` | 263 | Project |
|   gallery | Gallery | `pages/project/Gallery.vue` | 132 | Project |
| /instance/:id | Instance (layout) | `pages/instance/layout.vue` | 1085 | Instance |
|   worlds | InstanceWorlds | `pages/instance/worlds/index.vue` | 1008 | Instance |
|   share | InstanceShare | `pages/instance/share/index.vue` | 561 | Instance |
|   history | InstanceHistory | `pages/instance/history/index.vue` | 118 | Instance |
|   (index), projects/:type | InstanceContent, InstanceContentFilter | `pages/instance/content/index.vue` | 1921 | Instance |
|   files | InstanceFiles | `pages/instance/files/index.vue` | 149 | Instance |
|   screenshots | InstanceScreenshots | `pages/instance/screenshots/index.vue` | 11 | Instance |
|   logs | InstanceLogs | `pages/instance/logs/index.vue` | 119 | Instance |

| Route group | Closure files | Closure lines | Units touched |
| --- | --- | --- | --- |
| Home | 91 | 13,704 | A1, A2, A3, A4, A5, HOME1, HOME2, HOME3, INST5, SH5, SH6 |
| Servers | 21 | 2,513 | A1, A2, A3, A4, A5, HOST, INST2, SET1, SH4 |
| ServerManage | 30 | 2,753 | A1, A2, A3, A4, HOST, INST7 |
| Browse | 36 | 7,286 | A1, A2, A3, A4, A5, BROWSE |
| Skins | 27 | 3,812 | A1, A2, A4, SH2, SKIN |
| Screenshots | 33 | 5,677 | A1, A2, A3, A4, A5, SHOT |
| User | 24 | 4,382 | A1, A2, A3, A4, BROWSE, PROJ, SET1 |
| Project | 39 | 7,178 | A1, A2, A3, A4, A5, BROWSE, PROJ |
| Instance | 178 | 31,830 | A1, A2, A3, A4, A5, INST1, INST2, INST3, INST4, INST5, INST6, INST7, SET1, SET2, SET3, SET4, SH4, SH5, SH6, SHOT |

Feature folders each group pulls in (files that only that group reaches, by folder; shared files are in section 4):

| Group | Exclusive folders (lines) |
| --- | --- |
| Home | `components/ui/library` 4,596<br>`components/ui/world` 1,017<br>`components/ui/WelcomeScreen.vue` 172<br>`pages/Index.vue` 138<br>`features/library/shared-instances` 64 |
| Servers | `features/servers/core-servers.vue` 297<br>`platform/adapters` 18 |
| ServerManage | `platform/adapters` 319<br>`features/share-history/use-server-history.ts` 37 |
| Browse | `platform/adapters` 1,904 |
| Skins | `pages/Skins.vue` 1,356<br>`components/ui/skin` 1,184<br>`features/skins/legacy-preview-storage.ts` 10<br>`helpers/user-campaigns.ts` 7 |
| Screenshots | `pages/Screenshots.vue` 29 |
| User | `pages/User.vue` 412 |
| Project | `pages/project` 2,001<br>`components/ui/InstanceIndicator.vue` 68 |
| Instance | `features/instances/settings-modal` 3,312<br>`pages/instance/content` 1,921<br>`pages/instance/share` 1,450<br>`pages/instance/components` 1,113<br>`pages/instance/layout.vue` 1,085<br>`pages/instance/worlds` 1,008<br>`components/ui/world` 733<br>`components/ui/shared-instances` 372<br>`pages/instance/shared-instance-context.ts` 361<br>`composables/instances` 303<br>`components/ui/ExportModal.vue` 258<br>`features/servers/instance-push-button.vue` 248<br>`pages/instance/files` 149<br>`features/servers/create-server-from-instance-modal.vue` 135<br>`pages/instance/logs` 119<br>`pages/instance/history` 118<br>`components/ui/modal` 51<br>`features/instances/worlds` 51<br>`composables/useInstanceConsole.ts` 36<br>`pages/instance/instance-context.ts` 34<br>`features/share-history/use-play-instance-server.ts` 33<br>`features/library/shared-instances` 28<br>`providers/instance-backup.ts` 26<br>`helpers/logs.js` 18<br>`composables/users` 18<br>`features/instances/queries.ts` 18<br>`pages/instance/screenshots` 11 |


## 2. Shell

`src/App.vue` is 2,220 lines: `<script setup>` 1-1729 (1,728 lines), `<template>` 1731-2057 (327), scoped scss 2059-2205 and a global style block 2206-2220. It is the only mounter of the shell and every global modal. `main.js` (73 lines) boots: `loadBoot()`, config check, dynamic import of `App.vue` and `routes`, `installCrashScreen`, `setupErrorReporting`, VueQuery focus manager tied to the Tauri window, `i18n` plugins, tooltip and overlay-scrollbars directives.

What App.vue wires (counted from the file):

| Concern | Detail |
| --- | --- |
| Providers it creates | `provideAppUpdateDownloadProgress`, `provideBreadcrumbManager`, `provideContentInstall`, `provideCoreActions`, `provideFileDownload`, `provideIconCache`, `provideInstanceLaunchState`, `provideLoadingState`, `provideMinecraftAccounts`, `provideModalBehavior`, `provideModrinthClient`, `provideNotificationManager`, `providePageContext`, `providePopupNotificationManager`, `provideServerEula`, `provideServerInstall`, `provideServerOnboardingFlow`, `provideServerPlay`, `provideSettingsActions` (19), plus `providers/setup.ts` (auth, file drop, file picker, image viewer editor, instance import, tags, user country, user prefs, creation modal) |
| Queries | 6 `useQuery`/`useQueries` (settings, account, game options, synced options, max memory, user lookups) |
| Native | Tauri window API (`getCurrentWindow`, resize/maximize/decorations, window state save), `listen` events, `tauriFetch`, theme |
| Template | `AppTitleBar`, `AppSidebar` (8 `NavButton`), `RouterView` inside `Suspense`+`Transition`, `LoadingBar`, `NotificationPanel`, `PopupNotificationPanel`, `QuickInstanceSwitcher`, `SplashScreen`, `AccountSwitchOverlay`, `I18nDebugPanel` (ui), then 20 global modals (below) |
| Global modals | `ErrorModal`, `MinecraftAuthErrorModal`, `MinecraftRequiredModal`, `ModrinthAccountRequiredModal`, `InstallToPlayModal`, `UpdateToPlayModal`, `ModpackAlreadyInstalledModal`, `UnknownPackWarningModal`, `AddServerToInstanceModal`, `IconEditorModal`, `AddCoreModal`, `AppSettingsModal`, `SharedInstanceModals`, `SharedInstanceInviteHandler`, `InstanceActionModals`, `ServerPlayHandler`; from `@modrinth/ui`: `ContentInstallModal`, `ContentUpdaterModal`, `CreationFlowModal`, `ServerEulaModal`, `ServerOnboardingModal` |
| Runtime pieces | `useRouteLoading`, `useAppEvent`, `useTheme`, `useCheckDisableMouseover`, `useInstanceMetadataRefresh`, `useQuickInstanceLimit`, analytics, error reporting, startup debug |

Local files App.vue imports directly (everything the shell root needs from `src/`):

| File | Lines | Unit | UI symbols used | Third-party |
| --- | --- | --- | --- | --- |
| `app/runtime/use-route-loading.ts` | 135 | A4 | 0 | - |
| `app/shell/sidebar/index.vue` | 161 | SH1 | 3 | overlayscrollbars |
| `app/shell/title-bar/index.vue` | 94 | SH1 | 3 | - |
| `components/ui/ErrorModal.vue` | 408 | SH2 | 6 | - |
| `components/ui/NavButton.vue` | 87 | SH1 | 0 | - |
| `components/ui/QuickInstanceSwitcher.vue` | 497 | SH1 | 8 | - |
| `components/ui/SplashScreen.vue` | 258 | SH2 | 3 | - |
| `components/ui/download-manager/external-file-downloads.ts` | 103 | SH3 | 0 | - |
| `components/ui/install_flow/AddServerToInstanceModal.vue` | 143 | SH5 | 7 | - |
| `components/ui/install_flow/UnknownPackWarningModal.vue` | 79 | SH5 | 2 | - |
| `components/ui/instance_settings/InstanceIconEditorModal.vue` | 83 | SH5 | 3 | - |
| `components/ui/minecraft-auth-error-modal/MinecraftAuthErrorModal.vue` | 199 | SH2 | 5 | - |
| `components/ui/minecraft-required-modal/MinecraftRequiredModal.vue` | 133 | SH2 | 5 | - |
| `components/ui/modal/InstallToPlayModal.vue` | 487 | SH5 | 14 | - |
| `components/ui/modal/ModpackAlreadyInstalledModal.vue` | 96 | SH5 | 6 | - |
| `components/ui/modal/ModrinthAccountRequiredModal.vue` | 268 | SH5 | 6 | - |
| `components/ui/modal/UpdateToPlayModal.vue` | 338 | SH5 | 6 | - |
| `components/ui/shared-instances/shared-instance-invite-handler/index.vue` | 48 | SH6 | 1 | - |
| `composables/macCssFix.js` | 10 | A2 | 0 | - |
| `composables/use-app-event.ts` | 18 | A2 | 0 | - |
| `composables/use-app-settings.ts` | 69 | A2 | 0 | - |
| `composables/use-error.js` | 36 | A2 | 0 | - |
| `composables/use-instance-metadata-refresh.ts` | 87 | A2 | 0 | - |
| `composables/use-quick-instance-limit.ts` | 32 | A2 | 0 | - |
| `composables/use-theme.ts` | 139 | A2 | 1 | - |
| `config.ts` | 25 | A1 | 0 | - |
| `features/cores/add-core-modal.vue` | 379 | SH4 | 3 | - |
| `features/cores/use-cores.ts` | 48 | A5 | 1 | - |
| `features/crash/index.ts` | 62 | A4 | 0 | - |
| `features/hosting/play-handler.vue` | 60 | SH4 | 4 | - |
| `features/hosting/prefetch.ts` | 41 | SH4 | 5 | - |
| `features/instances/instance-actions/instance-action-modals.vue` | 54 | SH5 | 1 | - |
| `features/instances/launch-state.ts` | 42 | A5 | 1 | - |
| `features/java/queries.ts` | 52 | A5 | 0 | - |
| `features/library/shared-instances/shared-instance-modals.vue` | 145 | SH6 | 0 | - |
| `features/minecraft-accounts/context.ts` | 16 | SH2 | 1 | - |
| `features/servers/linked-servers.ts` | 231 | A5 | 2 | - |
| `features/settings/app-settings-modal/index.vue` | 418 | SET1 | 8 | - |
| `features/settings/settings-actions.ts` | 20 | SET1 | 1 | - |
| `helpers/account-appearance.ts` | 29 | A1 | 0 | - |
| `helpers/analytics.ts` | 178 | A1 | 0 | posthog-js |
| `helpers/auth.js` | 74 | A1 | 0 | - |
| `helpers/cache.js` | 108 | A1 | 0 | - |
| `helpers/error-reporting.ts` | 105 | A1 | 0 | @sentry/vue |
| `helpers/game-options.ts` | 87 | A2 | 0 | - |
| `helpers/install.ts` | 339 | A2 | 0 | - |
| `helpers/instance.ts` | 807 | A2 | 3 | - |
| `helpers/mr_auth.ts` | 47 | A1 | 0 | - |
| `helpers/project-links.ts` | 83 | A1 | 0 | - |
| `helpers/settings.ts` | 91 | A1 | 0 | - |
| `helpers/startup-debug.ts` | 41 | A1 | 1 | - |
| `helpers/state.ts` | 53 | A1 | 0 | - |
| `helpers/synced-options.ts` | 66 | A2 | 0 | - |
| `helpers/synced-packs.ts` | 70 | A2 | 2 | - |
| `helpers/user-preferences.ts` | 17 | A1 | 1 | - |
| `helpers/users.ts` | 77 | A1 | 0 | - |
| `helpers/utils.js` | 96 | A1 | 0 | - |
| `helpers/worlds.ts` | 525 | A2 | 1 | @sfirew/minecraft-motd-parser |
| `i18n.config.ts` | 79 | A1 | 4 | vue-i18n |
| `pages/instance/query-options.ts` | 176 | A5 | 1 | - |
| `platform/adapters/file-download.ts` | 101 | A1 | 1 | - |
| `platform/adapters/icon-cache.ts` | 57 | A1 | 1 | - |
| `platform/local.ts` | 65 | A1 | 0 | - |
| `platform/modrinth-client.ts` | 73 | A1 | 0 | - |
| `platform/opener.ts` | 8 | A1 | 0 | - |
| `platform/os.ts` | 34 | A1 | 0 | - |
| `platform/window.ts` | 9 | A1 | 0 | @tauri-apps/api, @tauri-apps/plugin-window-state |
| `providers/app-notifications.ts` | 48 | A3 | 3 | - |
| `providers/app-popup-notifications.ts` | 30 | A3 | 2 | - |
| `providers/app-update.ts` | 171 | A3 | 0 | - |
| `providers/content-install.ts` | 1109 | A3 | 8 | - |
| `providers/download-progress.ts` | 29 | A3 | 1 | - |
| `providers/server-install.ts` | 389 | A3 | 2 | - |
| `providers/setup.ts` | 41 | ROOT | 2 | - |
| `providers/setup/app-events.ts` | 59 | A3 | 0 | - |
| `providers/setup/auth.ts` | 50 | A3 | 5 | - |
| `providers/setup/user-preferences.ts` | 19 | A3 | 3 | - |
| `routes.js` | 199 | ROOT | 0 | - |
| `shared/breadcrumbs/index.ts` | 8 | A4 | 0 | - |
| `utils/app-messages.ts` | 8 | A1 | 1 | - |

Shell area files (App.vue is unit ROOT; the rest ports in parallel):

| Piece | Files | Unit | Needs |
| --- | --- | --- | --- |
| Title bar | `app/shell/title-bar/{index,action-bar,breadcrumbs,instance-tray,window-controls}.vue` | SH1 | Tauri window controls, breadcrumb manager (`shared/breadcrumbs`), download bar state, running processes |
| Sidebar + nav | `app/shell/sidebar/index.vue`, `components/ui/NavButton.vue`, `ProgressBar.vue` | SH1 | `overlayscrollbars` (sidebar), `router-link` active classes, instance list, `AppUpdateButton` |
| Quick instance switcher | `components/ui/QuickInstanceSwitcher.vue` (497) | SH1 | instances query, `useQuickInstanceLimit` |
| Splash / welcome | `SplashScreen.vue` (258), `WelcomeScreen.vue` (172) | SH2 / HOME3 | app loading state, onboarding checklist |
| Download manager | `components/ui/download-manager/*` (12 files) | SH3 | install-job events, `motion-v` (bar), file-download provider, debug export |
| Friends list | `features/friends/friends-list/*` | SH4 | `fuse.js` search, social contracts, Modrinth account |
| App settings | `features/settings/**` (modal + 12 tabs) | SET1-SET4 | settings queries, ace editor (command history), Java queries, sync sources |
| Global modals | `components/ui/modal/*`, `install_flow/*`, `shared-instances/*`, `minecraft-*-modal/*`, `ErrorModal` | SH2, SH5, SH6 | content-install provider (1,109 lines), shared-instance errors |
| Crash screen / boot | `features/crash/*`, `main.js`, `plugins/i18n*.ts` | A4, ROOT, A1 | vue error hooks (Vue-only: replace) |

Global composables and helpers the shell depends on are in section 4 (A1-A5).


## 3. `packages/ui` usage

The app imports **333 distinct symbols** from `@modrinth/ui` (barrel `packages/ui/index.ts`, resolved here to the defining file), plus 3 deep imports of `src/utils/ace-theme.ts`, `ace-mode-mcfunction.ts` and `src/locales/en-US/index.json`. They live in **224 files / 48,725 lines**. Their transitive closure inside `packages/ui` (following real imports, barrels bypassed) is **536 files / 101,796 lines** (of 815 source files in the package; stories and tests excluded). Closure is per file: a symbol that sits in a big file pulls the whole file, so the true need is slightly lower.

By kind: composable 24, util 117, component 137, provider 40, const 7, type 8.

Where the closure sits (lines, files):

| Folder | Lines | Files |
| --- | --- | --- |
| `src/components/base` | 22,317 | 96 |
| `src/layouts/shared/content-tab` | 9,369 | 39 |
| `src/components/servers` | 7,087 | 56 |
| `src/composables` | 6,769 | 56 |
| `src/utils` | 5,734 | 29 |
| `src/layouts/wrapped/hosting` | 4,866 | 16 |
| `src/components/project` | 4,551 | 33 |
| `src/layouts/shared/files-tab` | 4,307 | 26 |
| `src/components/modal` | 3,849 | 16 |
| `src/components/flows` | 3,634 | 22 |
| `src/components/image-viewer-editor` | 3,151 | 9 |
| `src/layouts/shared/browse-tab` | 3,039 | 11 |
| `src/layouts/shared/installation-settings` | 2,829 | 8 |
| `src/layouts/shared/user-profile` | 2,488 | 9 |
| `src/layouts/shared/server-settings` | 2,475 | 8 |
| `src/components/sharing` | 2,393 | 14 |
| `src/layouts/wrapped/settings` | 1,906 | 6 |
| `src/providers` | 1,560 | 27 |
| `src/components/search` | 1,418 | 5 |
| `src/components/version` | 1,335 | 7 |
| `src/components/user` | 1,161 | 6 |
| `src/components/skin` | 1,155 | 8 |
| `src/layouts/shared/console` | 1,087 | 8 |
| `src/layouts/shared/appearance-settings` | 845 | 7 |
| `src/components/nav` | 760 | 2 |
| `src/components/floating` | 606 | 3 |
| `src/components/notifications` | 530 | 1 |
| `src/layouts/shared/sharing-settings` | 480 | 6 |
| `src/components/page` | 84 | 1 |
| `src/locales.ts` | 11 | 1 |

**Batching rule.** Files are sorted by dependency level (a file is level 0 if it imports no other `packages/ui` file in the closure; otherwise 1 + the highest level it imports; import cycles are collapsed and kept in one batch), then by folder, then cut at about 2,000 lines (max 2,800). A batch only imports from earlier batches or itself, so batches of the same level are independent and can run in parallel. The two import cycles are `components/version/{VersionPage,VersionDependencyItem}` (kept in UB31) and the creation-flow-modal stages and context (kept in UB37). There is no "primitives" folder boundary in `packages/ui` that survives the import graph (for example `base/MarkdownEditorImpl.vue` imports `modal/NewModal.vue`), so the order is by level, with the folder as a tiebreak.

Sub-waves: 0a = batches ending at level 3 (UB01-UB16), 0b = level 4-7 (UB17-UB40), 0c = level 8-12 (UB41-UB48). App units list the highest batch they directly need.

| Batch | Wave | Level | Lines | Files | Folders (lines) | App symbols | Msgs | Needs batches | Route groups that need it | Design/widgets |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| UB01 | 0a | 0 | 2,294 | 28 | composables 1350; providers 514; utils 430 | 29 | 0 | - | all | virtual scroll, provide/inject, xterm, floating-ui, ace-builds |
| UB02 | 0a | 0 | 2,282 | 26 | c/base 2157; utils 125 | 17 | 0 | - | all | - |
| UB03 | 0a | 0 | 2,266 | 44 | c/base 577; c/skin 369; composables 251; utils 178 | 25 | 0 | - | all | three.js skin render, three |
| UB04 | 0a | 0-1 | 2,230 | 39 | composables 724; providers 573; layouts/shared/content-tab 389; utils 290 | 51 | 33 | UB01, UB03 | all | modal stack / transitions, provide/inject, ace-builds |
| UB05 | 0a | 1 | 2,223 | 15 | c/base 817; c/floating 591; composables 260; utils 239 | 8 | 0 | UB01-UB03 | all | three.js skin render, floating-ui, three |
| UB06 | 0a | 1 | 2,285 | 26 | composables 1077; layouts/shared/console 274; c/servers 271; layouts/shared/appearance-settings 227 | 9 | 0 | UB01-UB04 | all | three.js skin render, three, xterm |
| UB07 | 0a | 1-2 | 1,916 | 16 | composables 1069; layouts/wrapped/settings 536; layouts/shared/files-tab 184; providers 116 | 12 | 7 | UB01, UB03, UB04, UB06 | all | provide/inject |
| UB08 | 0a | 2 | 2,290 | 5 | utils 2290 | 7 | 495 | UB04 | all | - |
| UB09 | 0a | 2 | 1,055 | 5 | c/base 873; utils 182 | 4 | 29 | UB04, UB05 | all | - |
| UB10 | 0a | 2 | 2,239 | 3 | c/base 2239 | 2 | 0 | UB02, UB05 | all | flatpickr |
| UB11 | 0a | 2 | 2,699 | 9 | c/image-viewer-editor 1753; c/base 931; c/floating 15 | 5 | 162 | UB01-UB05 | all | fabric |
| UB12 | 0a | 2 | 2,234 | 20 | c/project 853; composables 694; c/skin 247; c/modal 170 | 14 | 107 | UB01-UB06 | all | three.js skin render, three |
| UB13 | 0a | 2 | 1,624 | 16 | layouts/shared/appearance-settings 362; c/servers 333; layouts/shared/files-tab 316; layouts/shared/installation-settings 310 | 2 | 113 | UB01-UB04, UB06, UB07 | Browse Instance SHELL ServerManage Servers | - |
| UB14 | 0a | 3 | 1,945 | 7 | utils 1389; providers 357; composables 199 | 19 | 41 | UB01, UB03, UB04, UB07-UB09, UB11 | all | provide/inject |
| UB15 | 0a | 3 | 2,291 | 10 | c/base 2291 | 5 | 6 | UB01, UB02, UB04, UB05, UB07-UB10 | all | - |
| UB16 | 0a | 3 | 2,205 | 20 | c/user 507; c/servers 395; c/skin 376; c/project 342 | 3 | 58 | UB01, UB03-UB08, UB11-UB13 | all | three.js skin render |
| UB17 | 0b | 3-4 | 2,282 | 16 | utils 611; c/base 606; composables 535; layouts/shared/files-tab 197 | 10 | 114 | UB01-UB05, UB07-UB09, UB14, UB15 | all | - |
| UB18 | 0b | 4 | 1,430 | 4 | c/base 1430 | 4 | 2 | UB01, UB04, UB07, UB09, UB10, UB15 | all | overlayscrollbars |
| UB19 | 0b | 4 | 2,285 | 9 | c/base 1582; c/search 355; c/project 242; c/user 101 | 4 | 12 | UB01-UB05, UB08-UB10, UB14-UB16 | Browse Home Instance Project SHELL ServerManage Skins User | three.js skin render, overlayscrollbars |
| UB20 | 0b | 4 | 2,203 | 13 | layouts/shared/browse-tab 1153; layouts/shared/content-tab 636; c/servers 267; composables 147 | 19 | 15 | UB01-UB04, UB06-UB08, UB12, UB14-UB17 | Browse Home Instance Project SHELL ServerManage Servers User | - |
| UB21 | 0b | 4-5 | 1,571 | 10 | c/base 1129; layouts/shared/content-tab 259; layouts/wrapped/hosting 183 | 8 | 0 | UB01, UB03-UB05, UB07-UB10, UB12, UB15-UB18 | all | xterm |
| UB22 | 0b | 5 | 2,239 | 2 | c/base 2239 | 3 | 8 | UB01, UB04, UB09, UB10, UB17, UB19 | Home Instance SHELL ServerManage | overlayscrollbars |
| UB23 | 0b | 5 | 2,636 | 5 | c/base 2636 | 4 | 34 | UB01, UB04, UB09, UB10, UB17, UB18 | Browse Instance SHELL ServerManage | motion-v |
| UB24 | 0b | 5 | 2,244 | 6 | c/modal 1123; c/notifications 530; c/nav 317; c/project 182 | 3 | 22 | UB02-UB05, UB07-UB09, UB11, UB12, UB14, UB15, UB17, UB18 | all | modal stack / transitions |
| UB25 | 0b | 5 | 2,254 | 11 | c/project 1249; c/version 521; c/sharing 325; c/search 86 | 2 | 17 | UB02-UB05, UB07, UB08, UB12, UB14, UB15, UB17-UB19 | Browse Instance Project SHELL ServerManage Servers User | - |
| UB26 | 0b | 5 | 2,210 | 13 | c/servers 867; layouts/shared/browse-tab 724; c/sharing 521; layouts/shared/console 98 | 4 | 74 | UB01-UB12, UB14-UB18, UB20 | Browse Instance Project SHELL ServerManage Servers User | - |
| UB27 | 0b | 5 | 2,190 | 9 | layouts/shared/content-tab 934; layouts/wrapped/settings 791; layouts/shared/files-tab 465 | 3 | 68 | UB01, UB02, UB04, UB07-UB11, UB14, UB15, UB17, UB18, UB21 | all | - |
| UB28 | 0b | 5-6 | 1,999 | 5 | c/base 1703; layouts/wrapped/hosting 296 | 2 | 65 | UB01, UB03-UB06, UB08-UB11, UB14, UB15, UB17, UB18, UB21, UB24 | Browse Home Instance Project SHELL Screenshots ServerManage User | codemirror |
| UB29 | 0b | 6 | 2,036 | 7 | c/base 985; c/modal 608; c/nav 443 | 4 | 18 | UB01-UB04, UB08-UB11, UB14-UB18, UB21, UB24 | all | modal stack / transitions, qrcode.vue |
| UB30 | 0b | 6 | 1,888 | 4 | c/modal 1824; c/project 64 | 3 | 15 | UB01-UB05, UB08, UB12, UB15, UB17-UB19, UB21, UB24, UB25 | Browse Instance SHELL ServerManage User | motion-v |
| UB31 | 0b | 6 | 2,281 | 8 | c/project 794; c/version 704; c/search 400; c/sharing 383 | 4 | 77 | UB01-UB05, UB07, UB08, UB10-UB12, UB14-UB19, UB24, UB25 | Browse Instance Project ServerManage | - |
| UB32 | 0b | 6 | 2,288 | 12 | c/servers 2215; c/sharing 73 | 0 | 90 | UB02-UB08, UB10, UB11, UB13-UB17, UB21, UB23, UB24, UB26 | Instance ServerManage | - |
| UB33 | 0b | 6 | 2,239 | 12 | layouts/shared/server-settings 815; layouts/shared/user-profile 594; c/servers 511; layouts/shared/sharing-settings 319 | 1 | 57 | UB01-UB12, UB14, UB15, UB17, UB18, UB21, UB24-UB26 | SHELL ServerManage User | - |
| UB34 | 0b | 6 | 2,242 | 14 | layouts/shared/files-tab 1251; layouts/shared/user-profile 648; layouts/shared/content-tab 262; layouts/shared/browse-tab 81 | 1 | 95 | UB01, UB02, UB04, UB07-UB11, UB13, UB17, UB21, UB24, UB27 | Browse Instance Project ServerManage User | ace-builds |
| UB35 | 0b | 6 | 2,210 | 8 | layouts/shared/content-tab 1393; layouts/wrapped/settings 564; layouts/wrapped/hosting 253 | 10 | 87 | UB01, UB02, UB04-UB08, UB10-UB12, UB14, UB15, UB17, UB18, UB20-UB24, UB27 | all | - |
| UB36 | 0b | 7 | 1,636 | 6 | c/search 577; c/project 548; c/user 418; c/base 93 | 3 | 47 | UB02-UB05, UB07-UB12, UB14-UB17, UB19, UB25, UB28, UB30, UB31 | Browse Home Instance Project SHELL Screenshots ServerManage User | - |
| UB37 | 0b | 7 | 3,328 | 17 | c/flows 3328 | 1 | 100 | UB01-UB04, UB06, UB08, UB10, UB12, UB15-UB18, UB21, UB25, UB26, UB29, UB35 | Browse Instance Project SHELL Servers User | - |
| UB38 | 0b | 7 | 2,211 | 6 | c/servers 881; layouts/shared/console 496; c/sharing 366; layouts/shared/installation-settings 333 | 2 | 33 | UB01, UB03, UB04, UB06, UB08, UB10, UB12-UB18, UB20, UB21, UB24-UB26, UB28, UB29, UB31-UB33, UB35 | Instance SHELL ServerManage | xterm |
| UB39 | 0b | 7 | 1,927 | 5 | layouts/shared/server-settings 1109; layouts/shared/files-tab 435; layouts/shared/installation-settings 194; layouts/shared/browse-tab 189 | 1 | 41 | UB01-UB05, UB08, UB10, UB13-UB15, UB17, UB18, UB20, UB21, UB23, UB24, UB26, UB28, UB32-UB35 | Browse Instance Project ServerManage | - |
| UB40 | 0b | 7 | 2,547 | 9 | layouts/shared/content-tab 2171; layouts/shared/files-tab 376 | 4 | 71 | UB01-UB04, UB07-UB10, UB12, UB15, UB17, UB18, UB20, UB21, UB24, UB27-UB29, UB35 | Home Instance SHELL ServerManage | - |
| UB41 | 0c | 7-8 | 2,068 | 9 | layouts/shared/installation-settings 578; c/sharing 429; layouts/wrapped/hosting 398; c/image-viewer-editor 324 | 4 | 34 | UB01-UB09, UB11, UB13-UB18, UB21, UB24, UB28, UB29, UB36-UB40 | Browse Instance Project SHELL Screenshots ServerManage Servers User | - |
| UB42 | 0c | 8 | 2,014 | 5 | layouts/shared/browse-tab 802; layouts/shared/files-tab 750; layouts/shared/server-settings 462 | 3 | 30 | UB01-UB04, UB06-UB10, UB13, UB14, UB17-UB21, UB23, UB26-UB29, UB32, UB34, UB36, UB38-UB40 | Browse Instance ServerManage | vue3-ace-editor |
| UB43 | 0c | 8 | 2,019 | 5 | layouts/wrapped/hosting 1077; layouts/shared/content-tab 942 | 2 | 43 | UB01, UB02, UB04, UB06, UB08-UB11, UB13, UB14, UB17, UB20-UB24, UB32, UB35, UB36, UB38, UB40, UB41 | Home Instance SHELL ServerManage | - |
| UB44 | 0c | 9 | 2,246 | 5 | layouts/shared/installation-settings 1193; c/image-viewer-editor 581; c/servers 472 | 2 | 35 | UB01-UB04, UB06, UB08, UB11, UB12, UB14, UB15, UB17, UB18, UB21, UB24, UB29, UB30, UB33, UB35, UB37-UB42 | Instance Project SHELL Screenshots ServerManage | - |
| UB45 | 0c | 9 | 1,898 | 2 | layouts/shared/user-profile 1151; layouts/shared/content-tab 747 | 3 | 61 | UB01-UB04, UB06, UB08-UB11, UB14-UB17, UB20-UB22, UB24, UB27, UB33-UB36, UB40, UB41, UB43 | Home Instance SHELL ServerManage User | - |
| UB46 | 0c | 9 | 1,529 | 2 | layouts/shared/content-tab 1440; layouts/wrapped/hosting 89 | 2 | 26 | UB01-UB04, UB08, UB10, UB13, UB14, UB17, UB20-UB22, UB27, UB28, UB30, UB32, UB34, UB35, UB40, UB43 | Instance ServerManage | - |
| UB47 | 0c | 10 | 1,673 | 3 | layouts/wrapped/hosting 1127; c/image-viewer-editor 307; composables 239 | 2 | 21 | UB01-UB04, UB06, UB08, UB09, UB11, UB12, UB14, UB17, UB20, UB21, UB30, UB34, UB35, UB40, UB44-UB46 | Instance Project Screenshots ServerManage | - |
| UB48 | 0c | 11-12 | 1,895 | 5 | layouts/wrapped/hosting 1226; c/servers 669 | 3 | 28 | UB01-UB09, UB11-UB18, UB20-UB23, UB26, UB28, UB29, UB32, UB33, UB36, UB41, UB42, UB44, UB47 | ServerManage | dompurify |

Per-batch file lists are in Appendix A. New paths: `packages/effect-ui/src/<path under packages/ui/src>` with `.vue` replaced by `.ts`; the batch table says which old folder each batch covers.

### 3.1 Every symbol the app imports (grouped by batch)

Uses = number of app files importing the symbol. "UI deps" = other `packages/ui` files that file imports directly (closure is the batch table).

**UB01** (2,294 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| createContext | composable | 18 | `providers/create-context.ts` | 80 | - |
| useDebugLogger | composable | 13 | `composables/debug-logger.ts` | 32 | - |
| serverKeys | util | 7 | `composables/server-queries.ts` | 100 | - |
| formatLoaderLabel | util | 3 | `utils/loaders.ts` | 41 | - |
| serverDetailQueryOptions | util | 3 | `composables/server-queries.ts` | 100 | - |
| serverListQueryOptions | util | 3 | `composables/server-queries.ts` | 100 | - |
| useScrollViewport | composable | 3 | `composables/virtual-scroll.ts` | 229 | - |
| getHostingServerAddress | util | 2 | `utils/servers.ts` | 10 | - |
| SANDBOX_HELP_URL | const | 2 | `utils/support-links.ts` | 2 | - |
| serverCoreQueryOptions | util | 2 | `composables/server-queries.ts` | 100 | - |
| shareHistoryKey | util | 2 | `composables/server-queries.ts` | 100 | - |
| useGhostReveal | composable | 2 | `composables/use-ghost-reveal.ts` | 19 | - |
| useReadyState | composable | 2 | `composables/use-ready-state.ts` | 24 | - |
| useServerNames | composable | 2 | `composables/server-queries.ts` | 100 | - |
| addServerVersions | util | 1 | `composables/server-setup.ts` | 90 | - |
| annotateFullDocument | util | 1 | `composables/i18n-debug.ts` | 254 | - |
| clearAllAnnotations | util | 1 | `composables/i18n-debug.ts` | 254 | - |
| hideKeyTooltip | util | 1 | `composables/i18n-debug.ts` | 254 | - |
| I18N_DEBUG_KEY | const | 1 | `composables/i18n-debug.ts` | 254 | - |
| I18N_INJECTION_KEY | const | 1 | `providers/i18n.ts` | 24 | - |
| I18nContext | util | 1 | `providers/i18n.ts` | 24 | - |
| I18nDebugContext | util | 1 | `composables/i18n-debug.ts` | 254 | - |
| initI18nDebugRuntime | util | 1 | `composables/i18n-debug.ts` | 254 | - |
| installTooltipDirective | util | 1 | `providers/tooltip.ts` | 396 | - |
| resolveServerPlatform | util | 1 | `utils/loaders.ts` | 41 | - |
| serverContentQueryKeys | util | 1 | `composables/server-queries.ts` | 100 | - |
| ServerLoader | util | 1 | `utils/loaders.ts` | 41 | - |
| ServerPlatform | util | 1 | `utils/loaders.ts` | 41 | - |
| setUpServer | util | 1 | `composables/server-setup.ts` | 90 | - |

**UB02** (2,282 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Accordion | component | 8 | `components/base/Accordion.vue` | 148 | - |
| EmptyState | component | 5 | `components/base/EmptyState.vue` | 76 | - |
| ProgressBar | component | 4 | `components/base/ProgressBar.vue` | 193 | - |
| AutoLink | component | 3 | `components/base/AutoLink.vue` | 50 | - |
| BulletDivider | component | 3 | `components/base/BulletDivider.vue` | 5 | - |
| Checkbox | component | 3 | `components/base/Checkbox.vue` | 86 | - |
| Collapsible | component | 3 | `components/base/Collapsible.vue` | 122 | - |
| truncatedTooltip | util | 3 | `utils/truncate.ts` | 32 | - |
| FilterPills | component | 2 | `components/base/FilterPills.vue` | 63 | - |
| GhostBlock | component | 2 | `components/base/GhostBlock.vue` | 7 | - |
| InlineEditableText | component | 2 | `components/base/InlineEditableText.vue` | 248 | - |
| NavTabs | component | 2 | `components/base/NavTabs.vue` | 521 | - |
| PageHeaderMetadata | component | 2 | `components/base/page-header/metadata/index.vue` | 91 | - |
| PageHeaderActions | component | 1 | `components/base/page-header/page-header-actions.vue` | 5 | - |
| prepareThemeColorTransition | util | 1 | `utils/theme-color-transition.ts` | 19 | - |
| RadioButtons | component | 1 | `components/base/RadioButtons.vue` | 48 | - |
| versionChangesGameVersion | util | 1 | `utils/version-compatibility.ts` | 74 | - |

**UB03** (2,266 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Toggle | component | 12 | `components/base/Toggle.vue` | 75 | - |
| TagItem | component | 7 | `components/base/TagItem.vue` | 20 | - |
| SegmentedBar | component | 4 | `components/base/SegmentedBar.vue` | 63 | - |
| ContentDiffItem | util | 3 | `layouts/shared/installation-settings/types.ts` | 64 | - |
| InvitePlayersUser | util | 3 | `components/sharing/invite-players-modal/types.ts` | 58 | - |
| CardAction | type | 2 | `layouts/shared/browse-tab/types.ts` | 68 | - |
| SmartClickable | component | 2 | `components/base/SmartClickable.vue` | 89 | - |
| BarSegment | component | 1 | `components/base/SegmentedBar.vue` | 63 | - |
| BrowseSelectedProject | util | 1 | `layouts/shared/browse-tab/types.ts` | 68 | - |
| CapeButton | component | 1 | `components/skin/CapeButton.vue` | 105 | - |
| CapeLikeTextButton | component | 1 | `components/skin/CapeLikeTextButton.vue` | 51 | - |
| getGameAwardsNominee | util | 1 | `components/project/game-awards.ts` | 23 | - |
| ImageViewerEditorData | util | 1 | `components/image-viewer-editor/types.ts` | 30 | - |
| ImageViewerEditorSavePayload | util | 1 | `components/image-viewer-editor/types.ts` | 30 | - |
| ImageViewerEditorSource | util | 1 | `components/image-viewer-editor/types.ts` | 30 | - |
| InviteLinkSettings | util | 1 | `components/sharing/invite-players-modal/types.ts` | 58 | - |
| InvitePlayersInvitePayload | util | 1 | `components/sharing/invite-players-modal/types.ts` | 58 | - |
| InvitePlayersSearchUser | util | 1 | `components/sharing/invite-players-modal/types.ts` | 58 | - |
| normalizeInviteKey | util | 1 | `components/sharing/invite-players-modal/types.ts` | 58 | - |
| ProjectBackgroundGradient | component | 1 | `components/project/ProjectBackgroundGradient.vue` | 44 | - |
| ProjectPageDescription | component | 1 | `components/project/ProjectPageDescription.vue` | 13 | - |
| SkinEarsData | type | 1 | `composables/skin-rendering/types.ts` | 74 | - |
| SkinLikeTextButton | component | 1 | `components/skin/SkinLikeTextButton.vue` | 98 | - |
| TagIcon | component | 1 | `components/base/TagIcon.vue` | 21 | - |
| UpdateAllSelection | util | 1 | `components/modal/update-all-modal/update-all-modal-types.ts` | 20 | - |

**UB04** (2,230 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| useVIntl | composable | 148 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| defineMessages | util | 138 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| injectNotificationManager | provider | 82 | `providers/web-notifications.ts` | 160 | create-context |
| injectAuth | provider | 29 | `providers/auth.ts` | 24 | create-context |
| injectModrinthClient | provider | 22 | `providers/api-client.ts` | 8 | create-context |
| useFormatDateTime | composable | 7 | `composables/format-date-time.ts` | 38 | i18n |
| AbstractWebNotificationManager | util | 6 | `providers/web-notifications.ts` | 160 | create-context |
| useScrollIndicator | composable | 6 | `composables/scroll-indicator.ts` | 181 | debug-logger |
| defineMessage | util | 5 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| MessageDescriptor | util | 4 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| AuthProvider | util | 2 | `providers/auth.ts` | 24 | create-context |
| IconCacheContext | util | 2 | `providers/icon-cache.ts` | 8 | create-context |
| injectFilePicker | provider | 2 | `providers/file-picker.ts` | 31 | create-context |
| injectServerEula | provider | 2 | `providers/server-eula.ts` | 6 | create-context |
| provideAuth | provider | 2 | `providers/auth.ts` | 24 | create-context |
| VIntlFormatters | util | 2 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| AuthFlow | util | 1 | `providers/auth.ts` | 24 | create-context |
| AuthRequestOptions | util | 1 | `providers/auth.ts` | 24 | create-context |
| AuthUser | util | 1 | `providers/auth.ts` | 24 | create-context |
| buildLocaleMessages | util | 1 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| createMessageCompiler | composable | 1 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| CrowdinMessages | util | 1 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| FileDownloadProvider | type | 1 | `providers/file-download.ts` | 22 | create-context |
| injectInstanceServerSource | provider | 1 | `providers/instance-server-source.ts` | 32 | create-context |
| injectLoadingState | provider | 1 | `providers/loading-state.ts` | 27 | create-context |
| injectPageContext | provider | 1 | `providers/page-context.ts` | 30 | create-context |
| injectServerPlay | provider | 1 | `providers/server-play.ts` | 9 | create-context |
| LoadingStateProvider | util | 1 | `providers/loading-state.ts` | 27 | create-context |
| LOCALES | const | 1 | `composables/i18n.ts` | 344 | i18n, i18n-debug |
| newestVersionForChannel | util | 1 | `layouts/shared/content-tab/utils/update-channels.ts` | 98 | - |
| NotificationPanelLocation | util | 1 | `providers/web-notifications.ts` | 160 | create-context |
| provideAppBackup | provider | 1 | `providers/app-backup.ts` | 13 | create-context |
| provideFileDownload | provider | 1 | `providers/file-download.ts` | 22 | create-context |
| provideFileDrop | provider | 1 | `providers/file-drop.ts` | 23 | create-context |
| provideFilePicker | provider | 1 | `providers/file-picker.ts` | 31 | create-context |
| provideIconCache | provider | 1 | `providers/icon-cache.ts` | 8 | create-context |
| provideImageViewerEditor | provider | 1 | `providers/image-viewer-editor.ts` | 15 | types, create-context |
| provideInstanceImport | provider | 1 | `providers/instance-import.ts` | 23 | create-context |
| provideInstanceServerSource | provider | 1 | `providers/instance-server-source.ts` | 32 | create-context |
| provideLoadingState | provider | 1 | `providers/loading-state.ts` | 27 | create-context |
| provideModalBehavior | provider | 1 | `providers/modal-behavior.ts` | 14 | create-context |
| provideModrinthClient | provider | 1 | `providers/api-client.ts` | 8 | create-context |
| provideNotificationManager | provider | 1 | `providers/web-notifications.ts` | 160 | create-context |
| providePageContext | provider | 1 | `providers/page-context.ts` | 30 | create-context |
| provideServerEula | provider | 1 | `providers/server-eula.ts` | 6 | create-context |
| provideServerPlay | provider | 1 | `providers/server-play.ts` | 9 | create-context |
| provideTags | provider | 1 | `providers/tags.ts` | 11 | create-context |
| provideUserCountry | provider | 1 | `providers/user-country.ts` | 28 | create-context |
| ServerPlayTarget | util | 1 | `providers/server-play.ts` | 9 | create-context |
| UpdateChannelPolicy | util | 1 | `layouts/shared/content-tab/utils/update-channels.ts` | 98 | - |
| WebNotification | util | 1 | `providers/web-notifications.ts` | 160 | create-context |

**UB05** (2,223 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Table | component | 6 | `components/base/Table.vue` | 493 | virtual-scroll, Checkbox |
| TableColumn | component | 6 | `components/base/Table.vue` | 493 | virtual-scroll, Checkbox |
| Tooltip | component | 3 | `components/floating/Tooltip.vue` | 301 | tooltip |
| PageHeaderMetadataItem | component | 2 | `components/base/page-header/metadata/page-header-metadata-item.vue` | 93 | AutoLink, BulletDivider, types |
| BackToParentLink | component | 1 | `components/base/BackToParentLink.vue` | 19 | AutoLink |
| FloatingMenu | component | 1 | `components/floating/FloatingMenu.vue` | 290 | floating-menu, tooltip |
| PageHeader | component | 1 | `components/base/page-header/index.vue` | 67 | types |
| PageHeaderBadgeItem | component | 1 | `components/base/page-header/page-header-badge-item.vue` | 82 | AutoLink, types |

**UB06** (2,285 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| sharedDiffItems | util | 3 | `composables/server-sharing/share-diff.ts` | 22 | types |
| blockedUsersQueryKey | util | 1 | `layouts/shared/user-profile/providers/user-profile.ts` | 27 | create-context |
| createServerOnboardingFlow | composable | 1 | `components/servers/onboarding/context.ts` | 70 | create-context |
| injectServerOnboardingFlow | provider | 1 | `components/servers/onboarding/context.ts` | 70 | create-context |
| provideAppearanceSettings | provider | 1 | `layouts/shared/appearance-settings/providers/appearance-settings.ts` | 227 | create-context, types |
| provideConsoleManager | provider | 1 | `layouts/shared/console/providers/console-manager.ts` | 39 | create-context, types |
| provideInstallationSettings | provider | 1 | `layouts/shared/installation-settings/providers/installation-settings.ts` | 126 | create-context, types |
| provideServerOnboardingFlow | provider | 1 | `components/servers/onboarding/context.ts` | 70 | create-context |
| provideUserProfile | provider | 1 | `layouts/shared/user-profile/providers/user-profile.ts` | 27 | create-context |

**UB07** (1,916 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| useRelativeTime | composable | 8 | `composables/how-ago.ts` | 79 | i18n, i18n |
| useFormatBytes | composable | 7 | `composables/format-bytes.ts` | 39 | i18n |
| injectUserPreferences | provider | 4 | `providers/user-preferences.ts` | 116 | i18n, auth, create-context, web-notifications |
| useFormatNumber | composable | 4 | `composables/format-number.ts` | 72 | i18n, i18n |
| useLoadingBarToken | composable | 3 | `composables/use-loading-bar-token.ts` | 43 | loading-state |
| useSharedInstanceEvent | composable | 3 | `composables/use-shared-instance-event.ts` | 40 | api-client |
| createConsoleState | composable | 1 | `composables/server-console.ts` | 425 | log-level, types |
| createLoadingStateCore | composable | 1 | `composables/use-loading-state-core.ts` | 61 | loading-state |
| daysLeft | util | 1 | `composables/how-ago.ts` | 79 | i18n, i18n |
| provideFileManager | provider | 1 | `layouts/shared/files-tab/providers/file-manager.ts` | 82 | create-context, types |
| setupUserPreferencesProvider | util | 1 | `providers/user-preferences.ts` | 116 | i18n, auth, create-context, web-notifications |
| UserPreferencesContext | type | 1 | `providers/user-preferences.ts` | 116 | i18n, auth, create-context, web-notifications |

**UB08** (2,290 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| commonMessages | util | 66 | `utils/common-messages.ts` | 1496 | i18n |
| formatLoader | util | 7 | `utils/tag-messages.ts` | 679 | i18n |
| commonSettingsMessages | util | 2 | `utils/common-messages.ts` | 1496 | i18n |
| GAME_MODES | const | 2 | `utils/game-modes.ts` | 41 | i18n |
| formatProjectTypeSentence | util | 1 | `utils/common-messages.ts` | 1496 | i18n |
| formatReportType | util | 1 | `utils/common-messages.ts` | 1496 | i18n |
| notifyHomeAddressOnce | util | 1 | `utils/home-address-notice.ts` | 21 | i18n |

**UB09** (1,055 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ButtonMenuOption | util | 18 | `components/base/buttons/types.ts` | 134 | use-anchored-teleport |
| ButtonMenuLeafOption | util | 2 | `components/base/buttons/types.ts` | 134 | use-anchored-teleport |
| FloatingActionBar | component | 2 | `components/base/FloatingActionBar.vue` | 334 | modal-stack, page-context |
| CopyCode | component | 1 | `components/base/CopyCode.vue` | 43 | i18n |

**UB10** (2,239 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Input | component | 26 | `components/base/inputs/Input.vue` | 189 | InputClearButton, InputFrame, types |
| Textarea | component | 1 | `components/base/inputs/Textarea.vue` | 111 | InputFrame, types |

**UB11** (2,699 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| IntlFormatted | component | 11 | `components/base/IntlFormatted.vue` | 120 | i18n, i18n-debug, i18n |
| ReadyTransition | component | 3 | `components/base/ReadyTransition.vue` | 98 | loading-state |
| getIconSymbolAsset | util | 2 | `components/base/icon-editor-modal/editor-catalog.ts` | 519 | i18n |
| LoadingBar | component | 1 | `components/base/LoadingBar.vue` | 100 | loading-state |
| TooltipDirective | component | 1 | `components/floating/TooltipDirective.vue` | 15 | tooltip, Tooltip |

**UB12** (2,234 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| UnknownFileSandboxNotice | component | 2 | `components/modal/UnknownFileSandboxNotice.vue` | 40 | i18n, support-links |
| AccountSwitchOverlay | component | 1 | `components/user/AccountSwitchOverlay.vue` | 49 | i18n |
| DEFAULT_INVITE_LINK_MAX_USES | const | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| invitedPlayerMethodMessages | util | 1 | `components/sharing/invited-players-table/types.ts` | 18 | i18n |
| InvitedPlayerRow | util | 1 | `components/sharing/invited-players-table/types.ts` | 18 | i18n |
| inviteLinkMaxAge | util | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| inviteLinkMaxUses | util | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| inviteLinkUrl | util | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| ProjectSidebarLinks | component | 1 | `components/project/ProjectSidebarLinks.vue` | 215 | i18n |
| remainingPlayerSlots | util | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| ServerPing | component | 1 | `components/project/server/ServerPing.vue` | 69 | i18n, TagItem |
| SHARED_INSTANCE_MAX_PLAYERS | const | 1 | `composables/server-sharing/invite-link.ts` | 150 | shareable |
| SkinButton | component | 1 | `components/skin/SkinButton.vue` | 247 | i18n |
| UserRoleIcon | component | 1 | `components/user/UserRoleIcon.vue` | 38 | i18n |

**UB13** (1,624 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| FilesFailure | util | 1 | `layouts/shared/files-tab/providers/instance-files.ts` | 294 | types, file-manager |
| useInstanceFiles | composable | 1 | `layouts/shared/files-tab/providers/instance-files.ts` | 294 | types, file-manager |

**UB14** (1,945 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| injectPopupNotificationManager | provider | 4 | `providers/popup-notifications.ts` | 301 | types, create-context |
| AbstractPopupNotificationManager | util | 3 | `providers/popup-notifications.ts` | 301 | types, create-context |
| GameVersion | util | 3 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| injectModrinthServerContext | provider | 2 | `providers/server-context.ts` | 56 | i18n, server-console, server-installation-tracker, types, create-context |
| serverIconImageQueryOptions | util | 2 | `composables/use-server-icon.ts` | 91 | editor-catalog, api-client, server-queries, use-cached-icon |
| useGeneratedIconSrc | composable | 2 | `composables/use-generated-icon-src.ts` | 43 | editor-catalog, render-icon |
| useServerIcon | composable | 2 | `composables/use-server-icon.ts` | 91 | editor-catalog, api-client, server-queries, use-cached-icon |
| generatedIconSrcQueryOptions | util | 1 | `composables/use-generated-icon-src.ts` | 43 | editor-catalog, render-icon |
| getHostingModEnvironmentOverride | util | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| isServerContentEnvironmentProjectType | util | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| parseServerContentEnvironment | util | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| PopupNotification | util | 1 | `providers/popup-notifications.ts` | 301 | types, create-context |
| PopupNotificationProgressItem | util | 1 | `providers/popup-notifications.ts` | 301 | types, create-context |
| PopupNotificationStandard | util | 1 | `providers/popup-notifications.ts` | 301 | types, create-context |
| ProjectType | type | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| providePopupNotificationManager | provider | 1 | `providers/popup-notifications.ts` | 301 | types, create-context |
| ServerContentEnvironment | type | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |
| serverIconEditorConfig | util | 1 | `composables/use-server-icon.ts` | 91 | editor-catalog, api-client, server-queries, use-cached-icon |
| Tags | type | 1 | `utils/search.ts` | 1291 | i18n, auto-icons, common-messages, disclosures, tag-messages |

**UB15** (2,291 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Avatar | component | 32 | `components/base/Avatar.vue` | 403 | debug-logger, use-cached-icon, FullImage |
| Slider | component | 6 | `components/base/Slider.vue` | 318 | Input, types |
| FileTreeSelect | component | 1 | `components/base/FileTreeSelect.vue` | 731 | format-bytes, format-date-time, i18n, auto-icons, truncate +1 |
| FormattedTag | component | 1 | `components/base/FormattedTag.vue` | 19 | i18n, tag-messages |
| PageHeaderMetadataTimeItem | component | 1 | `components/base/page-header/metadata/page-header-metadata-time-item.vue` | 66 | format-date-time, how-ago, types, page-header-metadata-item |

**UB16** (2,205 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| AppearanceSettingsLayout | component | 1 | `layouts/shared/appearance-settings/layout.vue` | 183 | Toggle, i18n, appearance-settings-theme-selector, AppearanceSettingRow, ProjectLayoutSelector +2 |
| ProjectSidebarCompatibility | component | 1 | `components/project/ProjectSidebarCompatibility.vue` | 159 | i18n, EnvironmentTags |
| ServerOnlinePlayers | component | 1 | `components/project/server/ServerOnlinePlayers.vue` | 42 | format-number, i18n, common-messages, StatItem |

**UB17** (2,282 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Button | component | 84 | `components/base/buttons/Button.vue` | 35 | ButtonFrame, types |
| ContentItem | util | 9 | `layouts/shared/content-tab/types.ts` | 196 | types |
| ButtonLink | component | 6 | `components/base/buttons/ButtonLink.vue` | 71 | ButtonFrame, types |
| ContentOwner | util | 2 | `layouts/shared/content-tab/types.ts` | 196 | types |
| AvatarGroup | component | 1 | `components/base/AvatarGroup.vue` | 152 | Avatar |
| AvatarGroupItem | component | 1 | `components/base/AvatarGroup.vue` | 152 | Avatar |
| ContentActionWarning | util | 1 | `layouts/shared/content-tab/types.ts` | 196 | types |
| ManagedContentProject | util | 1 | `layouts/shared/content-tab/types.ts` | 196 | types |
| ManagedContentVersion | util | 1 | `layouts/shared/content-tab/types.ts` | 196 | types |
| useInstanceLogs | composable | 1 | `layouts/shared/console/providers/instance-logs.ts` | 137 | server-console, types |

**UB18** (1,430 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| IconButton | component | 23 | `components/base/buttons/IconButton.vue` | 58 | ButtonFrame, types |
| ComboboxOption | component | 8 | `components/base/Combobox.vue` | 1211 | tooltip, ButtonFrame, types, Input |
| Combobox | component | 7 | `components/base/Combobox.vue` | 1211 | tooltip, ButtonFrame, types, Input |
| CheckCircleButton | component | 1 | `components/base/buttons/CheckCircleButton.vue` | 55 | ButtonFrame, types |

**UB19** (2,285 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| SkinPreviewRenderer | component | 2 | `components/skin/SkinPreviewRenderer.vue` | 5 | SkinPreviewRendererImpl |
| UserAvatar | component | 2 | `components/user/UserAvatar.vue` | 101 | Avatar |
| ProjectSidebarCreators | component | 1 | `components/project/ProjectSidebarCreators.vue` | 149 | i18n, AutoLink, Avatar |
| ProjectSidebarTags | component | 1 | `components/project/ProjectSidebarTags.vue` | 59 | i18n, FormattedTag, TagItem |

**UB20** (2,203 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| getTargetInstallPreferences | util | 4 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| requestInstall | util | 3 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| BrowseInstallContentType | util | 2 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| getLatestMatchingInstallVersion | util | 2 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| BrowseInstallPlan | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| BrowseInstallProject | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| flushStoredServerAddonInstallQueue | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| getProjectVersionFilterQuery | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| getSelectedInstallPreferences | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| getServerAddonInstallPlanProjectIds | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| getStoredServerAddonInstallQueue | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| preferencesDiffer | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| provideBrowseManager | provider | 1 | `layouts/shared/browse-tab/providers/browse-manager.ts` | 114 | create-context, search, types |
| readStoredServerInstallQueue | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| resolveInstallPlan | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| resolveServerAddonInstallPlans | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| stripServerRuntimeInstallFilters | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| stripServerRuntimeInstallOverrides | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |
| writeStoredServerInstallQueue | util | 1 | `layouts/shared/browse-tab/composables/install-logic.ts` | 1039 | update-channels, search |

**UB21** (1,571 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| Admonition | component | 23 | `components/base/Admonition.vue` | 257 | types, IconButton, format-date-time, how-ago, auto-icons |
| Card | component | 2 | `components/base/Card.vue` | 62 | IconButton |
| Chips | component | 1 | `components/base/Chips.vue` | 104 | Button |
| CollapsibleAdmonition | component | 1 | `components/base/CollapsibleAdmonition.vue` | 209 | IconButton |
| dedupeManagedContentItems | util | 1 | `layouts/shared/content-tab/utils/managed-content.ts` | 64 | common-messages, types |
| ManagedContentData | util | 1 | `layouts/shared/content-tab/providers/content-manager.ts` | 123 | types, update-all-modal-types, create-context, types |
| provideContentManager | provider | 1 | `layouts/shared/content-tab/providers/content-manager.ts` | 123 | types, update-all-modal-types, create-context, types |
| summarizeManagedContentCounts | util | 1 | `layouts/shared/content-tab/utils/managed-content.ts` | 64 | common-messages, types |

**UB22** (2,239 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| DropdownFilterBar | component | 1 | `components/base/DropdownFilterBar.vue` | 2118 | Button, types, i18n, virtual-scroll, tooltip +2 |
| DropdownFilterBarCategory | component | 1 | `components/base/DropdownFilterBar.vue` | 2118 | Button, types, i18n, virtual-scroll, tooltip +2 |
| ErrorInformationCard | component | 1 | `components/base/ErrorInformationCard.vue` | 121 | Button |

**UB23** (2,636 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| I18nDebugPanel | component | 1 | `components/base/I18nDebugPanel.vue` | 547 | IconButton, i18n-debug, Input |
| SegmentedControl | component | 1 | `components/base/SegmentedControl.vue` | 154 | Button |
| StackedAdmonitionItem | component | 1 | `components/base/StackedAdmonitions.vue` | 614 | Button, i18n |
| StackedAdmonitions | component | 1 | `components/base/StackedAdmonitions.vue` | 614 | Button, i18n |

**UB24** (2,244 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| NewModal | component | 35 | `components/modal/NewModal.vue` | 1023 | IconButton, i18n, modal-stack, scroll-indicator, modal-behavior +1 |
| GameAwardsNomineeCard | component | 1 | `components/project/GameAwardsNomineeCard.vue` | 182 | ButtonLink, IconButton, format-date-time, how-ago, i18n |
| NotificationPanel | component | 1 | `components/nav/NotificationPanel.vue` | 317 | Button, IconButton, modal-stack, web-notifications |

**UB25** (2,254 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ProjectPageVersions | component | 1 | `components/project/ProjectPageVersions.vue` | 819 | Button, how-ago, i18n, tag-messages, FloatingMenu +1 |
| ServerRegion | component | 1 | `components/project/server/ServerRegion.vue` | 43 | i18n, server-search, regions, TagItem |

**UB26** (2,210 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| SelectedProjectsFloatingBar | component | 2 | `layouts/shared/browse-tab/components/SelectedProjectsFloatingBar.vue` | 140 | Avatar, Button, FloatingActionBar, i18n, common-messages +2 |
| InvitedPlayersTable | component | 1 | `components/sharing/invited-players-table/index.vue` | 378 | AutoLink, Avatar, Button, IconButton, Input +7 |
| ServerListing | component | 1 | `components/servers/ServerListing.vue` | 240 | i18n, server-queries, use-server-icon, api-client, Avatar +3 |
| useBrowseSearch | composable | 1 | `layouts/shared/browse-tab/composables/use-browse-search.ts` | 502 | debug-logger, advanced-filter-preferences, search, server-search, types |

**UB27** (2,190 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| AccountProfileSettings | component | 1 | `layouts/wrapped/settings/AccountProfileSettings.vue` | 490 | Avatar, Button, FileButton, EmptyState, Input +7 |
| ContentItemMapping | util | 1 | `layouts/shared/content-tab/utils/content-item.ts` | 185 | i18n, common-messages, types, addon-environment |
| toContentItem | util | 1 | `layouts/shared/content-tab/utils/content-item.ts` | 185 | i18n, common-messages, types, addon-environment |

**UB28** (1,999 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ContextMenu | component | 11 | `components/base/buttons/ContextMenu.vue` | 153 | use-anchored-teleport, button-menu, ButtonMenuItem, ButtonMenuPanel, ButtonMenuSubmenu +1 |
| TeleportOverflowMenu | component | 11 | `components/base/buttons/TeleportOverflowMenu.vue` | 241 | use-anchored-teleport, Button, button-menu, ButtonMenuItem, ButtonMenuPanel +3 |

**UB29** (2,036 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ConfirmModal | component | 7 | `components/modal/ConfirmModal.vue` | 136 | Button, Input, NewModal |
| IconEditorModal | component | 1 | `components/base/icon-editor-modal/index.vue` | 491 | Avatar, Button, NewModal, i18n, web-notifications +4 |
| PopupNotificationPanel | component | 1 | `components/nav/PopupNotificationPanel.vue` | 443 | Button, types, IconButton, i18n, modal-stack +3 |
| ShareModal | component | 1 | `components/modal/ShareModal.vue` | 266 | ButtonLink, IconButton, web-notifications, debug-logger, NewModal +1 |

**UB30** (1,888 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| TabbedModal | component | 3 | `components/modal/TabbedModal.vue` | 789 | i18n, scroll-indicator, common-messages, truncate, LoadingIndicator +1 |
| TabbedModalTab | component | 2 | `components/modal/TabbedModal.vue` | 789 | i18n, scroll-indicator, common-messages, truncate, LoadingIndicator +1 |
| UnknownFileWarningModal | component | 2 | `components/modal/UnknownFileWarningModal.vue` | 294 | Button, i18n, scroll-indicator, Admonition, Checkbox +3 |

**UB31** (2,281 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| DependencyContext | util | 1 | `components/version/index.ts` | 13 | VersionChannelIndicator, VersionDependencyItem, VersionFilterControl, VersionPage, VersionSummary |
| ProjectSidebarDetails | component | 1 | `components/project/ProjectSidebarDetails.vue` | 509 | format-date-time, how-ago, i18n, api-client, common-messages +5 |
| ProjectSidebarServerInfo | component | 1 | `components/project/ProjectSidebarServerInfo.vue` | 240 | i18n, web-notifications, FormattedTag, TagItem, ServerModpackContentCard +2 |
| VersionPage | component | 1 | `components/version/VersionPage.vue` | 596 | format-bytes, format-date-time, format-number, how-ago, i18n +12 |

**UB33** (2,239 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ServerEulaModal | component | 1 | `components/servers/ServerEulaModal.vue` | 76 | Button, NewModal, i18n, common-messages |

**UB34** (2,242 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ConfirmDisableModal | component | 1 | `layouts/shared/content-tab/components/modals/ConfirmDisableModal.vue` | 101 | Admonition, Button, NewModal, i18n, common-messages +1 |

**UB35** (2,210 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| instanceContentQueries | util | 2 | `layouts/shared/content-tab/providers/instance-content.ts` | 151 | types, content-item |
| AccountSocialSettings | component | 1 | `layouts/wrapped/settings/AccountSocialSettings.vue` | 498 | Avatar, Button, Chips, EmptyState, Table +7 |
| ContentInstallInstance | component | 1 | `layouts/shared/content-tab/components/modals/ContentInstallModal.vue` | 585 | AutoLink, Avatar, Button, IconButton, Chips +8 |
| ContentInstallModal | component | 1 | `layouts/shared/content-tab/components/modals/ContentInstallModal.vue` | 585 | AutoLink, Avatar, Button, IconButton, Chips +8 |
| ContentInstallProjectInfo | component | 1 | `layouts/shared/content-tab/components/modals/ContentInstallModal.vue` | 585 | AutoLink, Avatar, Button, IconButton, Chips +8 |
| InlineBackupCreator | component | 1 | `layouts/shared/content-tab/components/modals/InlineBackupCreator.vue` | 155 | Button, i18n, server-permissions, server-context, common-messages +1 |
| InstanceContent | util | 1 | `layouts/shared/content-tab/providers/instance-content.ts` | 151 | types, content-item |
| InstanceContentOptions | type | 1 | `layouts/shared/content-tab/providers/instance-content.ts` | 151 | types, content-item |
| LanguageSettings | component | 1 | `layouts/wrapped/settings/language-settings/index.vue` | 66 | Admonition, AutoLink, IntlFormatted, i18n, i18n +4 |
| useInstanceContent | composable | 1 | `layouts/shared/content-tab/providers/instance-content.ts` | 151 | types, content-item |

**UB36** (1,636 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| SplitButton | component | 5 | `components/base/buttons/SplitButton.vue` | 88 | Button, ButtonGroup, TeleportOverflowMenu, types |
| MarkdownEditor | component | 1 | `components/base/MarkdownEditor.vue` | 5 | MarkdownEditorImpl |
| ProjectPageHeader | component | 1 | `components/project/ProjectPageHeader.vue` | 124 | i18n, format-number, Avatar, FormattedTag, index +7 |

**UB37** (3,328 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| CreationFlowContextValue | util | 4 | `components/flows/creation-flow-modal/creation-flow-context.ts` | 842 | debug-logger, i18n, server-setup, use-server-invite-link, loaders +9 |

**UB38** (2,211 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ContentDiffModal | component | 3 | `layouts/shared/installation-settings/components/ContentDiffModal.vue` | 333 | Admonition, Button, NewModal, UnknownFileSandboxNotice, i18n +5 |
| ConsolePageLayout | component | 1 | `layouts/shared/console/layout.vue` | 496 | Admonition, BaseTerminal, Button, CollapsibleAdmonition, Combobox +13 |

**UB39** (1,927 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| BrowseInstallHeader | component | 1 | `layouts/shared/browse-tab/header.vue` | 189 | Admonition, Avatar, IconButton, index, index +8 |

**UB40** (2,547 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ContentUpdaterModal | component | 2 | `layouts/shared/content-tab/components/modals/content-updater-modal/index.vue` | 753 | Avatar, Button, Input, ConfirmModal, NewModal +8 |
| ConfirmModpackUpdateModal | component | 1 | `layouts/shared/content-tab/components/modals/ConfirmModpackUpdateModal.vue` | 130 | Admonition, Button, NewModal, i18n, common-messages +1 |
| ConfirmUnlinkModal | component | 1 | `layouts/shared/content-tab/components/modals/ConfirmUnlinkModal.vue` | 185 | Admonition, Button, NewModal, debug-logger, i18n +2 |
| ContentCardItem | component | 1 | `layouts/shared/content-tab/components/ContentCardItem.vue` | 597 | AutoLink, Avatar, BulletDivider, types, IconButton +11 |

**UB41** (2,068 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| CreationFlowModal | component | 6 | `components/flows/creation-flow-modal/index.vue` | 133 | MultiStageModal, creation-flow-context |
| installServerCreationConfig | util | 1 | `components/flows/creation-flow-modal/server-install.ts` | 46 | server-setup, creation-flow-context |
| InvitePlayersModal | component | 1 | `components/sharing/invite-players-modal/index.vue` | 54 | NewModal, invite-players-content, types |
| SharedFilesPublishModal | component | 1 | `components/sharing/SharedFilesPublishModal.vue` | 375 | Admonition, Button, types, SplitButton, FileTreeSelect +7 |

**UB42** (2,014 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| BrowsePageLayout | component | 1 | `layouts/shared/browse-tab/layout.vue` | 473 | Admonition, Button, IconButton, Combobox, Input +16 |
| BrowseSidebar | component | 1 | `layouts/shared/browse-tab/sidebar.vue` | 329 | IconButton, Toggle, PhotosensitivityWarningModal, SearchSidebarFilter, i18n +6 |
| FilePageLayout | component | 1 | `layouts/shared/files-tab/layout.vue` | 750 | Button, ContextMenu, FloatingActionBar, UploadAdmonition, i18n +27 |

**UB43** (2,019 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ServersManageBackupsPage | component | 1 | `layouts/wrapped/hosting/manage/backups/index.vue` | 467 | Button, types, SplitButton, EmptyState, ErrorInformationCard +18 |
| ServersManageOverviewPage | component | 1 | `layouts/wrapped/hosting/manage/overview.vue` | 181 | server-permissions, layout, console-manager, instance-logs, api-client +2 |

**UB44** (2,246 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| InstallationSettingsLayout | component | 1 | `layouts/shared/installation-settings/layout.vue` | 1193 | Admonition, AutoLink, Avatar, BulletDivider, Button +19 |
| ServerOnboardingModal | component | 1 | `components/servers/onboarding/index.vue` | 205 | creation-flow-context, index, server-install, ServerShareUnlinkModal, i18n +9 |

**UB45** (1,898 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ManagedContentModal | component | 4 | `layouts/shared/content-tab/components/managed-content-modal/index.vue` | 747 | Avatar, BulletDivider, types, ButtonLink, DropdownFilterBar +13 |
| ManagedContentModalState | component | 1 | `layouts/shared/content-tab/components/managed-content-modal/index.vue` | 747 | Avatar, BulletDivider, types, ButtonLink, DropdownFilterBar +13 |
| UserProfilePageLayout | component | 1 | `layouts/shared/user-profile/layout.vue` | 1151 | Admonition, AutoLink, Avatar, Button, EmptyState +25 |

**UB46** (1,529 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ContentCardLayout | component | 1 | `layouts/shared/content-tab/layout.vue` | 1440 | Button, TeleportOverflowMenu, DropdownFilterBar, EmptyState, FilterPills +26 |
| ServersManageAccessPage | component | 1 | `layouts/wrapped/hosting/manage/[id]/access/access.vue` | 89 | DropdownFilterBar, AuditLogTable, i18n, server-context, web-notifications +2 |

**UB47** (1,673 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ImageViewerEditor | component | 2 | `components/image-viewer-editor/index.vue` | 307 | image-viewer-editor, editor, image-viewer-editor-types, types |
| ServersManageContentPage | component | 1 | `layouts/wrapped/hosting/manage/content.vue` | 1127 | types, ReadyTransition, UnknownFileWarningModal, update-all-modal-types, content-upload +23 |

**UB48** (1,895 lines)

| Symbol | Kind | Uses | File | Lines | UI deps |
| --- | --- | --- | --- | --- | --- |
| ServersManageFilesPage | component | 1 | `layouts/wrapped/hosting/manage/files.vue` | 241 | ReadyTransition, ConfigPushPromptModal, i18n, server-download, server-permissions +12 |
| ServersManagePlayPage | component | 1 | `layouts/wrapped/hosting/manage/[id]/play/play.vue` | 356 | Admonition, Button, ConfirmModal, ServerSharePushModal, types +20 |
| ServersManageRootLayout | component | 1 | `layouts/wrapped/hosting/manage/root.vue` | 629 | Avatar, IconButton, ErrorInformationCard, NavTabs, index +32 |


## 4. Shared app code

Everything non-visual that several features lean on. These are units A1-A5 (wave 0). "Used by" lists route groups whose closure reaches the file (Home, Srv = Servers list, Mgr = server manage, Brw = browse, Skn, Scr, Usr, Prj, Inst, Shell = App.vue root, Main = main.js only); "importers" is the number of distinct files that import it, "units" the units those files belong to.

**A1 Platform, helpers, config** (2,254 lines, 44 files)

| File | Lines | Used by | Importers | Importing units |
| --- | --- | --- | --- | --- |
| `assets/icons/index.js` | 3 | Prj Inst Shell | 5 | PROJ SH2 SH5 |
| `config.ts` | 25 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 10 | A1 BROWSE HOST INST2 INST6 ROOT SET2 +1 |
| `directives/overlayScrollbars.ts` | 37 | Main | 1 | ROOT |
| `helpers/account-appearance.ts` | 29 | Shell | 1 | ROOT |
| `helpers/analytics.ts` | 178 | Home Brw Skn Usr Prj Inst Shell | 28 | A1 A3 A4 HOME3 INST1 INST2 INST3 +9 |
| `helpers/auth.js` | 74 | Skn Shell | 6 | ROOT SH2 SKIN |
| `helpers/cache.js` | 108 | Home Mgr Brw Scr Usr Prj Inst Shell | 25 | A1 A2 A3 A5 BROWSE HOME1 INST1 +11 |
| `helpers/error-reporting.ts` | 105 | Shell | 4 | ROOT SET2 |
| `helpers/errors.ts` | 11 | Home Inst Shell | 13 | HOME1 INST3 SH3 SH4 SH5 SH6 |
| `helpers/friends.ts` | 193 | Inst Shell | 5 | INST6 SH4 |
| `helpers/import.js` | 50 | Shell | 2 | A3 SH5 |
| `helpers/jre.ts` | 43 | Inst Shell | 4 | A5 SET2 |
| `helpers/logs.js` | 18 | Inst | 1 | A2 |
| `helpers/metadata.js` | 11 | Brw Prj Inst Shell | 5 | BROWSE INST1 INST2 PROJ SH5 |
| `helpers/mr_auth.ts` | 47 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 12 | A1 INST6 ROOT SH1 SH4 SH5 SH6 |
| `helpers/native-drag-drop.ts` | 48 | Skn Inst Shell | 3 | A3 INST4 SKIN |
| `helpers/onboarding-checklist.ts` | 9 | Home Shell | 1 | A3 |
| `helpers/process.js` | 27 | Home Brw Scr Prj Inst Shell | 10 | A5 BROWSE HOME3 PROJ SET2 SH1 SH4 +1 |
| `helpers/project-links.ts` | 83 | Shell | 1 | ROOT |
| `helpers/reports.ts` | 25 | Home Inst Shell | 1 | SH6 |
| `helpers/settings.ts` | 91 | Home Brw Inst Shell | 26 | A5 BROWSE INST1 INST4 ROOT SET1 SET2 +5 |
| `helpers/startup-debug.ts` | 41 | Home Shell | 8 | A4 HOME3 ROOT SH2 |
| `helpers/state.ts` | 53 | Shell | 2 | ROOT SH1 |
| `helpers/tags.js` | 28 | Home Brw Usr Prj Inst Shell | 8 | A3 BROWSE HOME3 INST1 INST2 INST5 PROJ |
| `helpers/user-campaigns.ts` | 7 | Skn | 1 | SKIN |
| `helpers/user-preferences.ts` | 17 | Shell | 2 | A3 ROOT |
| `helpers/users.ts` | 77 | Home Usr Inst Shell | 7 | INST6 PROJ ROOT SET2 SH4 SH6 |
| `helpers/utils.js` | 96 | Home Brw Scr Prj Inst Shell | 16 | A2 HOME3 INST3 INST4 INST5 INST7 ROOT +5 |
| `i18n.config.ts` | 79 | Shell | 2 | A1 ROOT |
| `platform/adapters/file-download.ts` | 101 | Shell | 1 | ROOT |
| `platform/adapters/icon-cache.ts` | 57 | Shell | 2 | ROOT SH4 |
| `platform/adapters/local-file-upload.ts` | 32 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 1 | A1 |
| `platform/dialog.ts` | 48 | Home Brw Scr Prj Inst Shell | 11 | A1 A3 INST1 INST4 INST7 SH3 SH5 +1 |
| `platform/dialogs.ts` | 9 | Inst Shell | 3 | SET2 SET3 |
| `platform/files.ts` | 13 | Skn Scr Inst Shell | 5 | A2 A3 SHOT |
| `platform/local.ts` | 65 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 15 | A1 A2 A3 ROOT SH1 SH3 |
| `platform/modrinth-client.ts` | 73 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 51 | A1 A2 A3 A5 HOME3 HOST INST3 +7 |
| `platform/opener.ts` | 8 | Home Brw Usr Prj Inst Shell | 13 | A3 BROWSE INST4 PROJ ROOT SH2 SH3 +2 |
| `platform/ops.ts` | 114 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 8 | A1 A2 A3 INST7 SH3 |
| `platform/os.ts` | 34 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 10 | A1 A2 A4 INST5 ROOT SET1 |
| `platform/window.ts` | 9 | Skn Inst Shell | 4 | A1 ROOT SH1 |
| `plugins/i18n-debug.ts` | 49 | Main | 1 | ROOT |
| `plugins/i18n.ts` | 21 | Main | 1 | ROOT |
| `utils/app-messages.ts` | 8 | Skn Shell | 2 | ROOT SKIN |

**A2 Instance helpers and composables** (3,022 lines, 22 files)

| File | Lines | Used by | Importers | Importing units |
| --- | --- | --- | --- | --- |
| `composables/instances/use-managed-content-policy.ts` | 124 | Inst | 2 | INST2 INST4 |
| `composables/macCssFix.js` | 10 | Shell | 1 | ROOT |
| `composables/use-app-event.ts` | 18 | Home Brw Scr Prj Inst Shell | 22 | A2 A3 BROWSE HOME1 HOME3 INST3 INST4 +10 |
| `composables/use-app-settings.ts` | 69 | Home Brw Skn Usr Prj Inst Shell | 30 | A1 A3 A5 BROWSE HOME1 HOME2 HOME3 +14 |
| `composables/use-error.js` | 36 | Home Brw Skn Prj Inst Shell | 14 | A3 HOME3 INST3 INST5 ROOT SH1 SH2 +3 |
| `composables/use-image-thumbnail.ts` | 14 | Home Scr Inst | 3 | HOME2 SHOT |
| `composables/use-instance-metadata-refresh.ts` | 87 | Shell | 1 | ROOT |
| `composables/use-quick-instance-limit.ts` | 32 | Shell | 3 | ROOT SET1 SH1 |
| `composables/use-theme.ts` | 139 | Shell | 4 | ROOT SET1 SH1 SH2 |
| `composables/useInstanceConsole.ts` | 36 | Inst | 2 | INST3 INST7 |
| `composables/users/use-user-query.ts` | 18 | Inst | 1 | A5 |
| `helpers/game-options.ts` | 87 | Inst Shell | 10 | A2 INST2 ROOT SET3 SET4 |
| `helpers/install.ts` | 339 | Home Srv Mgr Brw Scr Usr Prj Inst Shell | 44 | A1 A2 A3 A5 HOME2 HOST INST1 +11 |
| `helpers/instance-groups.ts` | 43 | Home Scr Inst Shell | 7 | HOME1 HOME2 SH5 SHOT |
| `helpers/instance.ts` | 807 | Home Srv Mgr Brw Scr Usr Prj Inst Shell | 72 | A1 A2 A3 A5 BROWSE HOME1 HOME2 +18 |
| `helpers/shared-instance-errors.ts` | 298 | Home Inst Shell | 9 | A5 INST2 INST3 INST6 SH6 |
| `helpers/skins.ts` | 178 | Skn Shell | 6 | SH2 SKIN |
| `helpers/synced-options.ts` | 66 | Inst Shell | 7 | INST2 ROOT SET1 SET3 SH6 |
| `helpers/synced-packs.ts` | 70 | Inst Shell | 7 | A2 INST4 ROOT SET3 SH6 |
| `helpers/worlds.ts` | 525 | Home Brw Scr Prj Inst Shell | 27 | A2 A3 A5 BROWSE HOME3 INST3 INST5 +6 |
| `shared/composables/use-cached-server-icon.ts` | 9 | Mgr Brw | 2 | BROWSE HOST |
| `shared/composables/use-copy-as-paste.ts` | 17 | Shell | 3 | SH2 SH3 |

**A5 Instance shared data: contexts, queries, linked servers** (2,131 lines, 31 files)

| File | Lines | Used by | Importers | Importing units |
| --- | --- | --- | --- | --- |
| `components/ui/download-manager/shared-instance-publishes.ts` | 81 | Inst Shell | 5 | A5 INST2 INST3 SH3 SH6 |
| `components/ui/library/running-processes.ts` | 28 | Home Shell | 3 | HOME1 HOME3 SH1 |
| `features/cores/use-cores.ts` | 48 | Srv Inst Shell | 6 | A5 INST2 ROOT SET2 SH4 |
| `features/instances/launch-state.ts` | 42 | Inst Shell | 4 | A5 INST3 ROOT SH4 |
| `features/instances/linked-server/queries.ts` | 42 | Inst Shell | 1 | A5 |
| `features/instances/linked-server/use-linked-server.ts` | 134 | Inst Shell | 2 | INST3 SH4 |
| `features/instances/queries.ts` | 18 | Inst | 1 | INST4 |
| `features/instances/settings-modal/instance-settings-context.ts` | 15 | Inst Shell | 10 | INST1 INST2 SET4 |
| `features/instances/worlds/world-pins.ts` | 51 | Inst | 1 | INST5 |
| `features/java/queries.ts` | 52 | Inst Shell | 6 | INST1 ROOT SET2 |
| `features/library/hidden-instances/queries.ts` | 15 | Home Inst Shell | 2 | A5 |
| `features/library/hidden-instances/use-hidden-instances.ts` | 115 | Home Inst Shell | 8 | A5 HOME1 HOME3 INST3 SH1 SH5 SH6 |
| `features/library/hidden-instances/use-hidden-library-instances.ts` | 25 | Shell | 1 | SET1 |
| `features/library/library-instance.ts` | 32 | Home Inst Shell | 12 | A5 HOME1 HOME2 INST6 SET1 SH6 |
| `features/library/messages.ts` | 42 | Home Inst Shell | 7 | A5 HOME2 INST3 SET1 SH6 |
| `features/library/shared-instances/queries.ts` | 145 | Home Inst Shell | 6 | A5 HOME3 SH6 |
| `features/library/shared-instances/removal.ts` | 23 | Home Shell | 3 | HOME1 SH6 |
| `features/library/shared-instances/types.ts` | 16 | Home Inst Shell | 12 | A5 HOME1 HOME2 SET1 SH6 |
| `features/library/shared-instances/use-owned-shared-instance-limit.ts` | 28 | Inst | 1 | INST6 |
| `features/library/shared-instances/use-shared-instance-library-sync.ts` | 64 | Home | 1 | HOME1 |
| `features/library/shared-instances/use-shared-instance-owners.ts` | 61 | Home Shell | 2 | HOME1 SET1 |
| `features/library/shared-instances/use-uninstalled-shared-instances.ts` | 103 | Home Shell | 2 | A5 HOME1 |
| `features/sandbox/enable-instance-sandbox.ts` | 15 | Home Brw Prj Inst Shell | 9 | A3 INST4 SH4 SH5 SH6 |
| `features/sandbox/queries.ts` | 12 | Home Inst Shell | 3 | A5 INST1 SET2 |
| `features/sandbox/use-offer-sandbox.ts` | 25 | Home Inst Shell | 6 | INST4 SH5 SH6 |
| `features/servers/instance-server-source.ts` | 29 | Shell | 1 | ROOT |
| `features/servers/linked-servers.ts` | 231 | Srv Inst Shell | 10 | A5 INST2 INST3 INST5 ROOT SET2 SH6 |
| `features/servers/queries.ts` | 68 | Home Brw Prj Inst | 4 | BROWSE HOME3 INST3 PROJ |
| `pages/instance/instance-context.ts` | 34 | Inst | 10 | INST3 INST4 INST5 INST6 INST7 |
| `pages/instance/query-options.ts` | 176 | Home Brw Scr Inst Shell | 28 | A2 A5 BROWSE HOME3 INST1 INST2 INST3 +13 |
| `pages/instance/shared-instance-context.ts` | 361 | Inst | 7 | INST1 INST2 INST3 INST4 INST6 SH6 |

**A3 Providers (provide/inject, setup)** (2,247 lines, 18 files)

| File | Lines | Used by | Importers | Importing units |
| --- | --- | --- | --- | --- |
| `providers/app-events.ts` | 16 | Home Srv Mgr Brw Scr Usr Prj Inst Shell | 20 | A1 A2 A3 A5 INST2 INST7 ROOT +5 |
| `providers/app-notifications.ts` | 48 | Shell | 1 | ROOT |
| `providers/app-popup-notifications.ts` | 30 | Shell | 1 | ROOT |
| `providers/app-update.ts` | 171 | Shell | 2 | ROOT SH1 |
| `providers/content-install.ts` | 1109 | Brw Usr Prj Inst Shell | 5 | BROWSE INST4 PROJ ROOT |
| `providers/download-progress.ts` | 29 | Shell | 2 | ROOT SET1 |
| `providers/instance-backup.ts` | 26 | Inst | 2 | INST2 INST3 |
| `providers/onboarding-checklist.ts` | 59 | Home Shell | 5 | HOME3 ROOT SET1 SH1 SH2 |
| `providers/server-install.ts` | 389 | Home Brw Prj Inst Shell | 8 | BROWSE HOME3 INST3 INST5 PROJ ROOT SH5 |
| `providers/setup/app-events.ts` | 59 | Shell | 1 | ROOT |
| `providers/setup/auth.ts` | 50 | Shell | 1 | ROOT |
| `providers/setup/file-drop.ts` | 59 | Shell | 1 | ROOT |
| `providers/setup/file-picker.ts` | 76 | Shell | 1 | ROOT |
| `providers/setup/image-viewer-editor.ts` | 17 | Shell | 1 | ROOT |
| `providers/setup/instance-import.ts` | 46 | Shell | 1 | ROOT |
| `providers/setup/tags.ts` | 28 | Shell | 1 | ROOT |
| `providers/setup/user-country.ts` | 16 | Shell | 1 | ROOT |
| `providers/setup/user-preferences.ts` | 19 | Shell | 1 | ROOT |

**A4 Runtime: route loading, breadcrumbs, crash** (695 lines, 9 files)

| File | Lines | Used by | Importers | Importing units |
| --- | --- | --- | --- | --- |
| `app/runtime/use-app-loading-state.ts` | 104 | Shell | 1 | A4 |
| `app/runtime/use-route-loading.ts` | 135 | Shell | 1 | ROOT |
| `app/runtime/use-viewport-scroll-restore.ts` | 111 | Shell | 1 | A4 |
| `features/crash/crash-screen.vue` | 47 | Shell | 1 | A4 |
| `features/crash/index.ts` | 62 | Shell | 2 | ROOT |
| `shared/breadcrumbs/context.ts` | 58 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 3 | A4 |
| `shared/breadcrumbs/create-breadcrumb-manager.ts` | 123 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 3 | A4 |
| `shared/breadcrumbs/index.ts` | 8 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 14 | BROWSE HOME3 HOST INST3 PROJ ROOT SH1 +2 |
| `shared/breadcrumbs/use-breadcrumb.ts` | 47 | Home Srv Mgr Brw Skn Scr Usr Prj Inst Shell | 1 | A4 |

Notes for wave 0:

- **Boundary between A1/A2/A3/A5.** They import each other (helpers call providers, providers call helpers, A5 contexts call helpers) so they ship against agreed signatures. Do not split them across more than one agent per unit and keep the exported names as they are.
- **Data layer.** Every helper in A1/A2 wraps a Tauri `invoke`; the decision in the tracker is that contract calls go through `packages/client-runtime` (Effect-native). Vue Query hooks (`@tanstack/vue-query`, 106 app files) become Effect UI queries; the `*Keys`/`queryOptions` shape in `helpers/*.ts` and `features/**/queries.ts` is the thing to translate.
- **`providers/content-install.ts` (1,109 lines)** is the largest non-UI file in the app and is imported by Home, Browse, User, Project and Instance. It is in A3.
- **Dead code:** `app/shell/title-bar/instance-tray.ts` (53 lines) is imported only by its test, not by `instance-tray.vue`. Tests (`*.test.ts`) are not counted in scope.


## 5. Third-party widgets

App code (`apps/app-frontend/src`):

| Package | Role | Files | Where |
| --- | --- | --- | --- |
| @dnd-kit/vue | drag and drop (library, screenshots) | 6 | `components/ui/library/instance-group/index.vue`, `components/ui/library/instance-group/instance-card.vue`, `components/ui/library/instance-group/instance-group-dnd.vue`, `components/ui/screenshots-page/card.vue`, `components/ui/screenshots-page/group.vue`, `components/ui/screenshots-page/index.vue` |
| @dnd-kit/dom | drag and drop (instance card) | 1 | `components/ui/library/instance-group/instance-card.vue` |
| vuedraggable | sortable lists (library, skins, worlds) | 3 | `components/ui/library/index.vue`, `components/ui/skin/VirtualSkinSectionList.vue`, `pages/instance/worlds/index.vue` |
| overlayscrollbars | custom scrollbars (sidebar + directive) | 3 | `app/shell/sidebar/index.vue`, `directives/overlayScrollbars.ts`, `main.js` |
| vue3-ace-editor | ace code editor (command history modal) | 1 | `features/settings/syncing/command-history-modal.vue` |
| fuse.js | fuzzy search | 2 | `features/friends/friends-list/index.vue`, `features/settings/display/feature-flag-settings.vue` |
| motion-v | animation (download bar) | 1 | `components/ui/download-manager/download-manager-bar.vue` |
| @sfirew/minecraft-motd-parser | MOTD colour codes | 4 | `components/ui/world/RecentWorldsList.vue`, `components/ui/world/WorldItem.vue`, `helpers/worlds.ts`, `pages/instance/worlds/index.vue` |
| posthog-js | analytics | 1 | `helpers/analytics.ts` |
| @sentry/vue | error reporting | 1 | `helpers/error-reporting.ts` |
| @tauri-apps/api | Tauri core, window, events | 3 | `App.vue`, `helpers/native-drag-drop.ts`, `platform/window.ts` |
| @tauri-apps/plugin-http | Tauri fetch | 1 | `App.vue` |
| @tauri-apps/plugin-window-state | window state | 1 | `platform/window.ts` |
| vue-component-type-helpers | types only | 1 | `providers/setup/creation-modal.ts` |
| @taijased/vue-render-tracker | dev render overlay | 1 | `main.js` |

Core libs used everywhere (not widgets): vue 239 files, `@tanstack/vue-query` 106, `@modrinth/assets` icons 128, `@amberite/contracts` 59, `vue-router` 46, `@vueuse/core` 21, `dayjs` 13, `@modrinth/api-client` 54.

`packages/ui` closure:

| Package | Role | Files | Batches | Files (up to 4) |
| --- | --- | --- | --- | --- |
| @xterm/xterm | terminal (console, server logs) | 4 | UB01, UB06, UB21, UB38 | `layouts/shared/console/layout.vue`, `layouts/shared/console/composables/console-filtering.ts`, `components/base/BaseTerminal.vue`, `composables/terminal.ts` |
| @xterm/addon-fit | terminal fit | 1 | UB01 | `composables/terminal.ts` |
| @xterm/addon-search | terminal search | 1 | UB01 | `composables/terminal.ts` |
| three | 3D skin preview (WebGL) | 7 | UB03, UB05, UB06, UB12 | `components/skin/use-skin-preview-renderer.ts`, `components/skin/skin-preview-shader.ts`, `composables/skin-rendering/use-skin-preview-scene.ts`, `composables/skin-rendering/use-ears-mod-features.ts` +3 |
| fabric | canvas editor (image viewer/editor) | 1 | UB11 | `components/image-viewer-editor/use-image-editor.ts` |
| @codemirror/view | markdown editor | 1 | UB28 | `components/base/MarkdownEditorImpl.vue` |
| @codemirror/state | markdown editor | 1 | UB28 | `components/base/MarkdownEditorImpl.vue` |
| @codemirror/commands | markdown editor | 1 | UB28 | `components/base/MarkdownEditorImpl.vue` |
| @codemirror/language | markdown editor | 1 | UB28 | `components/base/MarkdownEditorImpl.vue` |
| @codemirror/lang-markdown | markdown editor | 1 | UB28 | `components/base/MarkdownEditorImpl.vue` |
| ace-builds | ace editor + log/mcfunction modes | 4 | UB01, UB04, UB34 | `utils/ace-define.ts`, `utils/ace-theme.ts`, `utils/ace-core.ts`, `layouts/shared/files-tab/components/editor/FileEditor.vue` |
| vue3-ace-editor | ace editor component | 1 | UB42 | `layouts/shared/files-tab/layout.vue` |
| @floating-ui/vue | tooltips, menus, popovers | 3 | UB01, UB05 | `providers/tooltip.ts`, `components/floating/FloatingMenu.vue`, `components/floating/Tooltip.vue` |
| flatpickr | date picker | 1 | UB10 | `components/base/inputs/DatePicker.vue` |
| qrcode.vue | QR codes | 1 | UB29 | `components/modal/ShareModal.vue` |
| dompurify | HTML sanitising | 1 | UB48 | `layouts/wrapped/hosting/manage/root.vue` |
| motion-v | animation | 2 | UB23, UB30 | `components/base/StackedAdmonitions.vue`, `components/modal/update-all-modal/index.vue` |
| overlayscrollbars | custom scrollbars | 3 | UB18, UB19, UB22 | `components/base/Combobox.vue`, `components/base/DropdownFilterBar.vue`, `components/base/MultiSelect.vue` |
| fuse.js | fuzzy search | 6 | UB04, UB19, UB25, UB27, UB33, UB45 | `layouts/shared/server-settings/pages/properties.vue`, `layouts/shared/content-tab/composables/content-search.ts`, `components/base/MultiSelect.vue`, `layouts/shared/content-tab/components/managed-content-modal/index.vue` +2 |
| lru-cache | cache | 3 | UB04, UB07 | `composables/format-date-time.ts`, `composables/how-ago.ts`, `composables/format-number.ts` |
| colord | colour maths | 1 | UB09 | `components/base/inputs/ColorPicker.vue` |
| es-toolkit | utilities | 1 | UB46 | `layouts/shared/content-tab/layout.vue` |
| intl-messageformat | ICU formatting | 2 | UB04, UB11 | `composables/i18n.ts`, `components/base/IntlFormatted.vue` |
| vue-i18n | i18n | 1 | UB04 | `composables/i18n.ts` |
| dayjs | dates | 1 | UB36 | `components/project/card/ProjectCard.vue` |

Not in the closure (so not needed): `apexcharts` (charts folder is unused by the app).


## 6. Translations

- **Wrapping.** `defineMessages({ key: { id, defaultMessage } })` (from `@modrinth/ui`, `packages/ui/src/composables/i18n.ts`) declares messages at module level; `const { formatMessage } = useVIntl()` formats them (148 app files, 1,440 `formatMessage(` calls). `<IntlFormatted>` renders messages with embedded tags (11 files). `commonMessages` / `commonSettingsMessages` come from `packages/ui/src/utils/common-messages.ts`.
- **Runtime.** `src/i18n.config.ts` builds a `vue-i18n` instance (`legacy: false`, ICU compiler `createMessageCompiler`, `buildLocaleMessages`, `LOCALES` from `@modrinth/ui`). `setLocale()` lazy-fetches the Crowdin JSON for the app and ui, falls back to `en-US`, and frees the previous locale. `plugins/i18n.ts` also provides an `I18nContext` (`locale`, `t`, `setLocale`) under `I18N_INJECTION_KEY`; `plugins/i18n-debug.ts` + `I18nDebugPanel` is a dev overlay.
- **Files.** App: `apps/app-frontend/src/locales/<locale>/index.json` (33 locales, en-US is the source: 1,600 keys, Crowdin format `{ "key": { "message": "..." } }`). UI: `packages/ui/src/locales/<locale>/index.json` (2,496 keys). Extraction: `formatjs extract` over source (`intl:extract` in each package.json), so the new code must keep the same `id`s and `defaultMessage`s or the 33 translations are lost.
- **Port consequence.** Keep message ids. The scrape/parity harness runs en-US only. A new `formatMessage` that reads the same JSON is enough; ids that are used by both a ui batch and an app unit must stay identical.

Messages and `formatMessage` calls per unit (app side; message = `id:` literal in a file that calls `defineMessage(s)`):

| Unit | Messages defined | `formatMessage(` calls | Old lines |
| --- | --- | --- | --- |
| A1 Platform, helpers, config | 1 | 0 | 2,254 |
| A2 Instance helpers and composables | 38 | 21 | 3,022 |
| A5 Instance shared data: contexts, queries, linked servers | 18 | 4 | 2,131 |
| A3 Providers (provide/inject, setup) | 1 | 1 | 2,247 |
| A4 Runtime: route loading, breadcrumbs, crash | 0 | 0 | 695 |
| SH1 Sidebar, title bar, tray, nav | 32 | 37 | 1,854 |
| SH2 Splash, errors, onboarding, accounts | 25 | 23 | 1,743 |
| SH3 Download manager | 89 | 47 | 2,454 |
| SH4 Friends, cores, hosting play handler | 30 | 33 | 1,810 |
| SH5 Global install/update/delete modals | 87 | 78 | 2,860 |
| SH6 Shared-instance modals and library sync | 79 | 67 | 2,713 |
| SET1 App settings modal, display, language | 74 | 62 | 1,767 |
| SET2 Settings: account, defaults, sharing, system, java | 129 | 140 | 3,007 |
| SET4 Game settings editor (synced options) | 362 | 53 | 3,699 |
| SET3 Settings: syncing, sandbox | 94 | 89 | 2,058 |
| INST1 Instance settings modal (general, java, window, hooks) | 83 | 73 | 1,713 |
| INST2 Instance settings: installation, synced options, linked server | 71 | 65 | 2,279 |
| INST3 Instance layout, header, admonitions | 70 | 62 | 2,198 |
| INST4 Instance content tab | 13 | 16 | 1,921 |
| INST5 Instance worlds tab | 103 | 105 | 2,573 |
| INST6 Instance share tab | 39 | 43 | 1,450 |
| INST7 Instance files, logs, history, screenshots tabs | 3 | 4 | 959 |
| HOME1 Library core (page, toolbar, state) | 59 | 53 | 2,617 |
| HOME2 Library instance groups, cards, drag and drop | 30 | 44 | 1,979 |
| HOME3 Home page, recent worlds | 26 | 27 | 1,327 |
| BROWSE Browse page | 34 | 40 | 2,489 |
| PROJ Project pages and user page | 28 | 67 | 2,481 |
| SKIN Skins page | 57 | 71 | 2,550 |
| SHOT Screenshots page | 63 | 81 | 2,821 |
| HOST Servers list and server manage | 0 | 0 | 337 |
| ROOT Root: App.vue, main.js, routes.js | 33 | 34 | 2,533 |

App total: 1,771 message ids across 141 files. Biggest single files: `features/settings/syncing/game-settings-modal/messages.ts` 285, `components/ui/download-manager/use-install-job-display.ts` 51, `components/ui/screenshots-page/index.vue` 48, `components/ui/world/WorldItem.vue` 46, `features/settings/syncing/game-settings-modal/keybinds.ts` 44, `pages/Skins.vue` 35. UI side: 2,491 message ids; biggest batches: UB08 495, UB11 162, UB17 114, UB13 113, UB12 107 (UB08 is `utils/*` message tables such as `common-messages`, `tag-messages`, `loaders`).

App locale keys by area (`en-US/index.json`, first two segments): settings 551, instance 142 (+ instance.settings 111, shared-instance 29, worlds 32), library 118, skins 57, screenshots 51, action-bar 45, modal 45, download-manager 28, synced-content 22, browse 22, features-settings 19, install 18, appearance-settings 16, project 15, java-selector 14, behavior-settings 13, nav 11.


## 7. Proposed fan-out

**Rules.** One agent per unit, units own disjoint files (Appendix B lists every file; every non-test file in `apps/app-frontend/src` is in exactly one unit). New code lives at `apps/app-ui/src/<same relative path>` with `.vue` becoming `.ts` (one Effect UI component per old component: Schemas plus `init`/`update`/`view`). `packages/ui` batches land at `packages/effect-ui/src/<same path under packages/ui/src>`; `effect-ui` never imports `client-runtime`, so `layouts/*` batches take what they need through injected capabilities. Each unit writes its own fake world and parity states; `apps/app-ui/parity/states.ts` today only has `home` and the three `servers-*` states.

**Waves.** 0 = shared app code (A1-A5) and base components (UB01-UB48, three sub-waves by dependency level); 1 = shell and shared feature modules (SH, SET); 2 = pages (INST, HOME, BROWSE, PROJ, SKIN, SHOT, HOST); 3 = root assembly (ROOT). Pages do not need to wait for shell units (page-area compare), only for the batches and wave-0/1 units in their "Depends on". Same-wave dependencies are listed with `=` in the graph below; those units agree on exported signatures first.

### 7.1 App units

| ID | Unit | Wave | Old lines | Files | Size | Owns (old dirs, lines; new = `apps/app-ui/src/` + same) | Depends on units (= same wave) | Needs UI batches (last, closure size) | Shown by | Msgs | Opinionated design? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Platform, helpers, config | 0 | 2,254 | 44 | M | `helpers/` 1,469<br>`platform/` 373<br>`platform/adapters/` 190 | A2= A3= | UB07 (6 batches) | no screen; exercised by every state | 1 | Partly: Tauri invoke wrappers to client-runtime Effects; mechanical after the pattern is set |
| A2 | Instance helpers and composables | 0 | 3,022 | 22 | L | `helpers/` 2,413<br>`composables/` 441<br>`composables/instances/` 124 | A1= A3= A5= | UB27 (20 batches) | no screen; exercised by every state | 38 | Partly: same as A1; instance.ts is 807 lines of invoke wrappers |
| A5 | Instance shared data: contexts, queries, linked servers | 0 | 2,131 | 31 | M | `pages/instance/` 571<br>`features/library/shared-instances/` 440<br>`features/servers/` 328 | A1= A2= A3= | UB35 (26 batches) | no screen; instance/server data for Instance, Home, settings | 18 | Partly: vue-query keys/options to Effect UI queries |
| A3 | Providers (provide/inject, setup) | 0 | 2,247 | 18 | M | `providers/` 1,877<br>`providers/setup/` 370 | A1= A2= A5= | UB35 (26 batches) | no screen; exercised by every state | 1 | Yes: Vue provide/inject to Effect UI services; content-install (1,109) is a cross-feature state machine |
| A4 | Runtime: route loading, breadcrumbs, crash | 0 | 695 | 9 | S | `app/runtime/` 350<br>`shared/breadcrumbs/` 236<br>`features/crash/` 109 | A1= | UB17 (14 batches) | no screen; route transitions, breadcrumbs, crash screen | 0 | Yes: routing, transitions, route loading, scroll restore (tracker: council) |
| SH1 | Sidebar, title bar, tray, nav | 1 | 1,854 | 11 | M | `app/shell/title-bar/` 944<br>`components/ui/` 626<br>`app/shell/sidebar/` 161 | A1 A2 A3 A4 A5 SH2= SH3= SH4= | UB28 (21 batches) | shell area of any state (title bar, sidebar, quick switcher, tray) | 32 | No: mechanical port |
| SH2 | Splash, errors, onboarding, accounts | 1 | 1,743 | 10 | M | `components/ui/` 666<br>`components/ui/minecraft-auth-error-modal/` 346<br>`features/minecraft-accounts/` 306 | A1 A2 A3 SH1= SH5= | UB24 (20 batches) | startup splash, error modal, onboarding checklist, MC sign-in modals | 25 | No: mechanical port |
| SH3 | Download manager | 1 | 2,454 | 12 | M | `components/ui/download-manager/` 2,454 | A1 A2 A3 A5 | UB18 (15 batches) | download bar/panel during an install | 89 | Partly: job-event store (621 + 434 lines) drives the bar and panel |
| SH4 | Friends, cores, hosting play handler | 1 | 1,810 | 10 | M | `features/friends/friends-list/` 653<br>`features/hosting/` 504<br>`features/cores/` 490 | A1 A2 A3 A5 SH5= SH6= | UB38 (34 batches) | friends list (sidebar), add-core modal, server play handler | 30 | No: mechanical port |
| SH5 | Global install/update/delete modals | 1 | 2,860 | 17 | L | `components/ui/modal/` 1,571<br>`features/instances/` 402<br>`components/ui/` 258 | A1 A2 A3 A5 | UB45 (43 batches) | install/update-to-play, add server, delete, export, icon editor modals | 87 | No: mechanical port |
| SH6 | Shared-instance modals and library sync | 1 | 2,713 | 17 | L | `components/ui/shared-instances/shared-instance-install-modal/` 836<br>`components/ui/shared-instances/shared-instance-invite-handler/` 508<br>`components/ui/shared-instances/` 466 | A1 A2 A3 A5 SH5= | UB45 (43 batches) | shared-instance install/publish/update modals, invite handler, library cards | 79 | No: mechanical port |
| SET1 | App settings modal, display, language | 1 | 1,767 | 12 | M | `features/settings/display/` 1,067<br>`features/settings/app-settings-modal/` 426<br>`features/settings/display/hidden-instances-settings/` 254 | A1 A2 A3 A5 SET2= SET3= SH2= SH5= SH6= | UB35 (29 batches) | app settings modal: display tabs | 74 | No: mechanical port |
| SET2 | Settings: account, defaults, sharing, system, java | 1 | 3,007 | 23 | L | `features/settings/system/resource-management-settings/` 929<br>`features/settings/account/` 483<br>`features/java/java-selector/` 461 | A1 A2 A5 SET1= SET3= SH3= SH4= SH5= | UB36 (32 batches) | app settings modal: account, defaults, sharing, system tabs | 129 | No: mechanical port |
| SET4 | Game settings editor (synced options) | 1 | 3,699 | 10 | L | `features/settings/syncing/game-settings-modal/` 3,699 | A2 A3 A5 SET1= | UB30 (24 batches) | game settings modal (app settings syncing, instance synced options) | 362 | No: mechanical port |
| SET3 | Settings: syncing, sandbox | 1 | 2,058 | 8 | M | `features/settings/syncing/` 1,569<br>`features/sandbox/sandbox-settings-form/` 489 | A1 A2 A5 SET4= SH6= | UB45 (43 batches) | app settings modal: syncing tab and its modals | 94 | No: mechanical port |
| INST1 | Instance settings modal (general, java, window, hooks) | 2 | 1,713 | 9 | M | `features/instances/settings-modal/` 1,713 | A1 A2 A5 SET1 SET2 SET3 SH5 INST2= | UB30 (24 batches) | /instance/:id settings modal: general, java, window, hooks | 83 | No: mechanical port |
| INST2 | Instance settings: installation, synced options, linked server | 2 | 2,279 | 7 | M | `features/instances/settings-modal/` 1,336<br>`features/servers/` 680<br>`features/instances/settings-modal/relink-shared-instance/` 263 | A1 A2 A3 A5 SET1 SET3 SET4 SH4 SH6 INST1= | UB44 (43 batches) | /instance/:id settings modal: installation, synced options, relink, linked server | 71 | No: mechanical port |
| INST3 | Instance layout, header, admonitions | 2 | 2,198 | 12 | M | `pages/instance/` 1,085<br>`pages/instance/components/admonitions/` 600<br>`pages/instance/components/page-header/` 513 | A1 A2 A3 A4 A5 SH5 SH6 INST1= INST2= INST7= | UB36 (32 batches) | /instance/:id layout, header, admonitions | 70 | No: mechanical port |
| INST4 | Instance content tab | 2 | 1,921 | 1 | M | `pages/instance/content/` 1,921 | A1 A2 A3 A5 SH5 SH6 | UB46 (44 batches) | /instance/:id and /instance/:id/projects/:type | 13 | No: mechanical port |
| INST5 | Instance worlds tab | 2 | 2,573 | 9 | L | `pages/instance/worlds/` 1,008<br>`components/ui/world/` 832<br>`components/ui/world/modal/` 733 | A1 A2 A3 A5 SH5 INST2= | UB28 (21 batches) | /instance/:id/worlds | 103 | No: mechanical port |
| INST6 | Instance share tab | 2 | 1,450 | 11 | S | `pages/instance/share/` 1,450 | A1 A2 A5 SH4 SH5 INST2= | UB41 (41 batches) | /instance/:id/share | 39 | No: mechanical port |
| INST7 | Instance files, logs, history, screenshots tabs | 2 | 959 | 11 | S | `features/share-history/` 562<br>`pages/instance/files/` 149<br>`pages/instance/logs/` 119 | A1 A2 A3 A5 SET2 SHOT= | UB42 (40 batches) | /instance/:id/{files,logs,history,screenshots} | 3 | No: mechanical port |
| HOME1 | Library core (page, toolbar, state) | 2 | 2,617 | 9 | L | `components/ui/library/` 2,170<br>`components/ui/library/library-toolbar/` 447 | A1 A2 A5 SH5 SH6 HOME2= | UB28 (23 batches) | / (library list, toolbar, selection bar) | 59 | Partly: use-library.ts (1,348) is the whole Library state machine |
| HOME2 | Library instance groups, cards, drag and drop | 2 | 1,979 | 10 | M | `components/ui/library/instance-group/` 1,979 | A2 A5 SH5 SH6 HOME1= | UB28 (21 batches) | / (grouped library, drag and drop) | 30 | Yes: @dnd-kit drag, drag-gather, group collapse |
| HOME3 | Home page, recent worlds | 2 | 1,327 | 5 | S | `components/ui/world/` 1,017<br>`components/ui/` 172<br>`pages/` 138 | A1 A2 A3 A4 A5 HOME1= INST5= | UB36 (26 batches) | / (recent worlds, welcome screen) | 26 | No: mechanical port |
| BROWSE | Browse page | 2 | 2,489 | 3 | M | `platform/adapters/browse/` 2,489 | A1 A2 A3 A4 A5 | UB42 (42 batches) | /browse/:projectType | 34 | No: mechanical port |
| PROJ | Project pages and user page | 2 | 2,481 | 8 | M | `pages/project/` 2,001<br>`pages/` 412<br>`components/ui/` 68 | A1 A2 A3 A4 A5 SET1 BROWSE= | UB47 (47 batches) | /project/:id/*, /user/:user | 28 | No: mechanical port |
| SKIN | Skins page | 2 | 2,550 | 5 | L | `pages/` 1,356<br>`components/ui/skin/` 1,184<br>`features/skins/` 10 | A1 A2 A4 SH2 | UB29 (22 batches) | /skins | 57 | Yes: three.js skin renderer, virtual list, edit modal |
| SHOT | Screenshots page | 2 | 2,821 | 9 | L | `components/ui/screenshots-page/` 2,792<br>`pages/` 29 | A1 A2 A4 A5 | UB47 (47 batches) | /screenshots and /instance/:id/screenshots | 63 | Yes: 1,715-line page, canvas viewer/editor, dnd, virtual layout |
| HOST | Servers list and server manage | 2 | 337 | 9 | S | `platform/adapters/hosting/manage/` 319<br>`platform/adapters/hosting/` 18 | A1 A2 A4 INST2= INST7= | UB48 (48 batches) | /hosting/manage/, /hosting/manage/:id/* | 0 | No: mechanical port |
| ROOT | Root: App.vue, main.js, routes.js | 3 | 2,533 | 4 | L | `App.vue` 2,220<br>`routes.js` 199<br>`main.js` 73 | A1 A2 A3 A4 A5 SET1 SH1 SH2 SH3 SH4 SH5 SH6 BROWSE HOME3 HOST INST3 INST4 INST5 INST6 INST7 PROJ SHOT SKIN | UB44 (43 batches) | whole window; last to land | 33 | Yes: global layout, modal hosts, 19 providers, listeners, Suspense/Transition, boot |

Notes on specific units:

- **A1/A2/A3/A5.** One cluster of 116 files across four units that import each other. Land A1 and A5 first (leaves), then A2, then A3, or give the cluster one agent for the first pass.
- **HOST** is 337 old lines (the seven `manage/*-page.vue` files are 7-11 line wrappers around `@modrinth/ui` `ServersManage*Page` layouts) but needs UB43-UB48 and most of the content, files, backups and access layouts: about 17k lines of `packages/ui` that only Servers and ServerManage use. Port it last in wave 2 and treat the UI batches as the real work.
- **SET4** (game settings editor, 3,699 lines) is 1,443 lines of message definitions (`messages.ts`) plus keybind and option editors; mechanical but long.
- **SH6** and **SH5** own the global modals that `App.vue` mounts; ROOT only mounts them.
- **SHOT** is shown twice: `/screenshots` (29-line page) and the Instance screenshots tab (11 lines) both render `components/ui/screenshots-page/index.vue`.
- **Same-wave cycles.** SH1-SH6, SET1-SET4 and INST1-INST3 import each other (a title bar opens a modal that a sibling unit owns). They agree on exported names and props up front, then land in this order: SH5, SH6, SH2, SH3, SH4, SH1; SET4, SET3, SET2, SET1; INST2, INST1, INST3.
- **A units and UI batches.** A1-A5 import `@modrinth/ui` symbols only for providers, formatters and a few components (A3 and A5 reach UB35, 26 batches in closure). They can start in parallel with 0a and write against the agreed effect-ui names; their parity is only checkable once the batches they import exist.
- **HOME3** imports `WorldItem` from INST5; both are wave 2, so INST5 lands first (or HOME3 stubs it).

### 7.2 `packages/ui` batches (wave 0)

48 units, full table with files, levels, needs, widgets and message counts is in section 3; per-batch file lists are in Appendix A. Summary by sub-wave:

| Sub-wave | Batches | What |
| --- | --- | --- |
| 0a | UB01-UB16 (levels 0-3) | leaf utils, providers, base primitives (Button, Avatar, inputs, floating, icons), skin renderer parts |
| 0b | UB17-UB40 (levels 4-7) | composite base (tables, combobox, markdown editor, modals), project/version/user/search cards, server and sharing components, flows, shared layouts (content-tab, files-tab, browse-tab, console) |
| 0c | UB41-UB48 (levels 8-12) | top-level layouts: installation settings, server settings, user profile, hosting pages, image viewer editor consumers |

Lines per sub-wave: 0a 34,078, 0b 52,376, 0c 15,342.

Batches that need an opinionated decision (not mechanical):

| Batches | Decision |
| --- | --- |
| UB01, UB04, UB07, UB14 | `providers/*` and most `composables/*` use Vue `provide/inject` (`createContext`). Effect UI needs one agreed context/service pattern before these land. |
| UB01, UB05 | Floating UI (`@floating-ui/vue`): tooltips, menus, popovers, `TeleportOverflowMenu`. Needs one positioning decision (floating-ui vs CSS anchoring) and a teleport story. |
| UB04, UB24, UB29 | Modal stack, focus handling, enter/leave transitions (`NewModal`, `MultiStageModal`, `modal-stack.ts`). Depends on the Vue transition helper (tracker A5). |
| UB03, UB05, UB06, UB12 | Skin rendering with `three` (`composables/skin-rendering`, `SkinPreviewRenderer`): WebGL lifecycle outside the Effect UI view. |
| UB11 | Image viewer/editor on `fabric` canvas (UB11 holds the editor, 3,151 lines in total): imperative canvas inside a declarative view. |
| UB01, UB06, UB21, UB38 | xterm terminal (`composables/terminal.ts`, console layouts, `BaseTerminal`): imperative widget. |
| UB28 | `MarkdownEditor` on CodeMirror. |
| UB03, UB04, UB06, UB07, UB13, UB16, UB17, UB20, UB21, UB26-UB28, UB33-UB35, UB38-UB48 | `layouts/shared/*` and `layouts/wrapped/*` own data fetching (`@tanstack/vue-query` + `@modrinth/api-client`) inside the component library. `effect-ui` cannot import `client-runtime`, so each layout needs an injected capability interface. |
| UB06, UB12, UB25, UB37, UB41 | Creation flow modal (3,328 lines, multi-stage with a context cycle). |

### 7.3 Totals

| Measure | Value |
| --- | --- |
| Old app lines in scope (`apps/app-frontend/src`, no tests) | 66,541 in 376 files |
| Old `packages/ui` lines in scope (closure of imports) | 101,796 in 536 files |
| Total old lines | 168,337 |
| Units | 31 app + 48 ui batches = 79 |
| Waves | 4 (0 with sub-waves 0a-0c, 1, 2, 3) |
| Locale keys that must survive | app 1,600; ui 2,496 (33 locales) |

Out of scope but present: `*.test.ts` (6 files), `helpers/types.d.ts`, `locales/*` JSON, `assets/*`, `packages/ui` stories, the rest of `packages/ui` that nothing in the app reaches (charts, changelog, brand, unused server pages, stories).

### 7.4 Riskiest units

| Unit | Why |
| --- | --- |
| ROOT | `App.vue` is 2,220 lines that create 19 providers, run ~36 hooks/listeners, host 20 global modals and own the layout, Suspense and route transition. It lands last, depends on everything, and the tracker flags routing, transitions and data loading as council topics. |
| A3 (with A1/A2/A5) | 91 files that import each other and are imported by every feature; `content-install.ts` (1,109 lines) and `server-install.ts` (389) hold cross-feature install state. Every later unit codes against whatever provider pattern this sets. |
| UI layouts: content-tab, installation-settings, files-tab, hosting (UB20-UB48 layout batches) | About 21k old lines of data-fetching layouts that live in `packages/ui` but need capabilities `effect-ui` cannot import. INST4 (1,921), INST2 and HOST are only thin shells over them, and HOST needs 17k lines of UI for 337 lines of app code. |
| SHOT (with UB11/UB44/UB47) | 1,715-line screenshots page with dnd and virtual layout, on top of a fabric canvas image editor (3,151 lines). Used by two routes. |
| SKIN (with UB03/UB12/UB16) | three.js skin renderer inside a declarative view, plus a virtualised section list and an edit modal; WebGL parity screenshots are the least deterministic. |

Next after those: HOME2 (`@dnd-kit` drag-gather, 2,038 lines), HOME1 (`use-library.ts` is 1,348 lines of state), UB37 (creation flow, 3,328 lines).

## Appendix A. `packages/ui` batch file lists

Format: path under `packages/ui/` (lines, level). Bold = imported by the app directly.

**UB01** (2,294 lines, 28 files)

**`composables/debug-logger.ts`** (32, L0); `composables/dynamic-font-size.ts` (117, L0); **`composables/i18n-debug.ts`** (254, L0); `composables/install-jobs.ts` (68, L0); `composables/server-installation-tracker.ts` (104, L0); `composables/server-power.ts` (18, L0); `composables/server-preferences.ts` (14, L0); **`composables/server-queries.ts`** (100, L0); **`composables/server-setup.ts`** (90, L0); `composables/terminal.ts` (281, L0); **`composables/use-ghost-reveal.ts`** (19, L0); **`composables/use-ready-state.ts`** (24, L0); **`composables/virtual-scroll.ts`** (229, L0); **`providers/create-context.ts`** (80, L0); `providers/floating-menu.ts` (14, L0); **`providers/i18n.ts`** (24, L0); **`providers/tooltip.ts`** (396, L0); `utils/ace-core.ts` (6, L0); `utils/ace-define.ts` (10, L0); `utils/disclosures.ts` (74, L0); `utils/events.ts` (8, L0); `utils/file-extensions.ts` (162, L0); **`utils/loaders.ts`** (41, L0); `utils/markdown-code.ts` (42, L0); `utils/modified-selection.ts` (44, L0); `utils/project-types.ts` (31, L0); **`utils/servers.ts`** (10, L0); **`utils/support-links.ts`** (2, L0)

**UB02** (2,282 lines, 26 files)

**`utils/theme-color-transition.ts`** (19, L0); **`utils/truncate.ts`** (32, L0); **`utils/version-compatibility.ts`** (74, L0); **`components/base/Accordion.vue`** (148, L0); **`components/base/AutoLink.vue`** (50, L0); `components/base/BasicMarkdownText.vue` (47, L0); `components/base/BigOptionButton.vue` (49, L0); **`components/base/BulletDivider.vue`** (5, L0); `components/base/buttons/ButtonGroup.vue` (85, L0); **`components/base/Checkbox.vue`** (86, L0); **`components/base/Collapsible.vue`** (122, L0); **`components/base/EmptyState.vue`** (76, L0); **`components/base/FilterPills.vue`** (63, L0); `components/base/FullImage.vue` (74, L0); **`components/base/GhostBlock.vue`** (7, L0); **`components/base/InlineEditableText.vue`** (248, L0); `components/base/inputs/InputClearButton.vue` (30, L0); `components/base/inputs/types.ts` (2, L0); `components/base/LoadingIndicator.vue` (113, L0); **`components/base/NavTabs.vue`** (521, L0); **`components/base/page-header/metadata/index.vue`** (91, L0); **`components/base/page-header/page-header-actions.vue`** (5, L0); `components/base/page-header/types.ts` (36, L0); **`components/base/ProgressBar.vue`** (193, L0); `components/base/ProgressSpinner.vue` (58, L0); **`components/base/RadioButtons.vue`** (48, L0)

**UB03** (2,266 lines, 44 files)

`components/base/ScrollablePanel.vue` (122, L0); **`components/base/SegmentedBar.vue`** (63, L0); `components/base/SimpleBadge.vue` (16, L0); **`components/base/SmartClickable.vue`** (89, L0); `components/base/StatItem.vue` (5, L0); `components/base/Tabs.vue` (124, L0); **`components/base/TagIcon.vue`** (21, L0); **`components/base/TagItem.vue`** (20, L0); **`components/base/Toggle.vue`** (75, L0); `components/page/NormalPage.vue` (84, L0); `components/base/icon-editor-modal/generated-icon.ts` (8, L0); `components/base/icon-editor-modal/render-icon.ts` (33, L0); `components/base/icon-editor-modal/types.ts` (1, L0); `components/image-viewer-editor/image-viewer-editor-types.ts` (49, L0); **`components/image-viewer-editor/types.ts`** (30, L0); **`components/modal/update-all-modal/update-all-modal-types.ts`** (20, L0); `components/project/card/ProjectCardTitle.vue` (23, L0); **`components/project/game-awards.ts`** (23, L0); **`components/project/ProjectBackgroundGradient.vue`** (44, L0); `components/project/ProjectCardList.vue` (28, L0); **`components/project/ProjectPageDescription.vue`** (13, L0); **`components/skin/CapeButton.vue`** (105, L0); **`components/skin/CapeLikeTextButton.vue`** (51, L0); `components/skin/skin-preview-shader.ts` (115, L0); **`components/skin/SkinLikeTextButton.vue`** (98, L0); **`composables/skin-rendering/types.ts`** (74, L0); `composables/skin-rendering/use-skin-preview-controls.ts` (61, L0); `composables/skin-rendering/use-skin-preview-loading.ts` (89, L0); `utils/webgl/skin-rendering.ts` (178, L0); **`components/sharing/invite-players-modal/types.ts`** (58, L0); `composables/server-sharing/config-files.ts` (27, L0); `components/servers/access/events/BaseEvent.vue` (9, L0); `components/servers/access/events/types.ts` (69, L0); `components/servers/labels/Separator.vue` (3, L0); `components/servers/labels/ServerPlayerCount.vue` (17, L0); `components/servers/ServerStatCard.vue` (55, L0); `layouts/shared/appearance-settings/components/AppearanceSettingRow.vue` (37, L0); `layouts/shared/appearance-settings/types.ts` (36, L0); `layouts/shared/sharing-settings/types.ts` (6, L0); `layouts/shared/console/types.ts` (22, L0); **`layouts/shared/installation-settings/types.ts`** (64, L0); `layouts/shared/server-settings/tabs.ts` (65, L0); `layouts/shared/user-profile/utils.ts` (68, L0); **`layouts/shared/browse-tab/types.ts`** (68, L0)

**UB04** (2,230 lines, 39 files)

`layouts/shared/files-tab/composables/file-drag-state.ts` (120, L0); `layouts/shared/files-tab/types.ts` (61, L0); `layouts/shared/files-tab/utils.ts` (9, L0); `layouts/shared/content-tab/components/modals/content-updater-modal/use-content-updater-filtering.ts` (68, L0); `layouts/shared/content-tab/components/modals/content-updater-modal/use-content-updater-selection.ts` (88, L0); `layouts/shared/content-tab/composables/bulk-operations.ts` (70, L0); `layouts/shared/content-tab/composables/changing-items.ts` (21, L0); `layouts/shared/content-tab/composables/content-search.ts` (44, L0); **`layouts/shared/content-tab/utils/update-channels.ts`** (98, L0); `layouts/wrapped/settings/language-settings/language-settings-coverage.ts` (15, L0); `layouts/wrapped/hosting/manage/backups/use-focused-backup.ts` (49, L0); **`composables/format-date-time.ts`** (38, L1); **`composables/i18n.ts`** (344, L1); `composables/modal-stack.ts` (83, L1); **`composables/scroll-indicator.ts`** (181, L1); `composables/sticky-observer.ts` (78, L1); **`providers/api-client.ts`** (8, L1); **`providers/app-backup.ts`** (13, L1); **`providers/auth.ts`** (24, L1); **`providers/file-download.ts`** (22, L1); **`providers/file-drop.ts`** (23, L1); **`providers/file-picker.ts`** (31, L1); **`providers/icon-cache.ts`** (8, L1); **`providers/image-viewer-editor.ts`** (15, L1); **`providers/instance-import.ts`** (23, L1); **`providers/instance-server-source.ts`** (32, L1); **`providers/loading-state.ts`** (27, L1); **`providers/modal-behavior.ts`** (14, L1); **`providers/page-context.ts`** (30, L1); `providers/project-page.ts` (73, L1); **`providers/server-eula.ts`** (6, L1); **`providers/server-play.ts`** (9, L1); `providers/server-settings-modal.ts` (16, L1); **`providers/tags.ts`** (11, L1); **`providers/user-country.ts`** (28, L1); **`providers/web-notifications.ts`** (160, L1); `utils/ace-mode-log.ts` (71, L1); `utils/ace-theme.ts` (22, L1); `utils/auto-icons.ts` (197, L1)

**UB05** (2,223 lines, 15 files)

`utils/use-anchored-teleport.ts` (239, L1); **`components/base/BackToParentLink.vue`** (19, L1); `components/base/inputs/InputFrame.vue` (63, L1); **`components/base/page-header/index.vue`** (67, L1); **`components/base/page-header/metadata/page-header-metadata-item.vue`** (93, L1); **`components/base/page-header/page-header-badge-item.vue`** (82, L1); **`components/base/Table.vue`** (493, L1); **`components/floating/FloatingMenu.vue`** (290, L1); **`components/floating/Tooltip.vue`** (301, L1); `components/image-viewer-editor/image-viewer-editor-censor-object.ts` (15, L1); `components/modal/update-all-modal/use-update-all-selection.ts` (86, L1); `components/modal/update-all-modal/use-update-all-truncated-tooltip.ts` (18, L1); `components/project/card/ProjectCardAuthor.vue` (39, L1); `components/skin/use-skin-preview-renderer.ts` (158, L1); `composables/skin-rendering/use-ears-mod-features.ts` (260, L1)

**UB06** (2,285 lines, 26 files)

`composables/skin-rendering/use-skin-preview-animation.ts` (410, L1); `composables/skin-rendering/use-skin-preview-fit.ts` (583, L1); `components/flows/creation-flow-modal/shared.ts` (3, L1); `components/sharing/server-sharing-update/handoff.ts` (62, L1); `composables/server-sharing/cache.ts` (27, L1); **`composables/server-sharing/share-diff.ts`** (22, L1); `composables/server-sharing/shareable.ts` (35, L1); `components/servers/access/AuditLogEventCell.vue` (13, L1); `components/servers/access/events/EventInlineText.vue` (23, L1); `components/servers/access/types.ts` (19, L1); `components/servers/labels/ServerSubdomainLabel.vue` (57, L1); `components/servers/labels/ServerUptimeLabel.vue` (66, L1); **`components/servers/onboarding/context.ts`** (70, L1); `components/servers/onboarding/use-dismiss-server-intro.ts` (23, L1); **`layouts/shared/appearance-settings/providers/appearance-settings.ts`** (227, L1); `layouts/shared/sharing-settings/providers/sharing-settings.ts` (20, L1); `layouts/shared/console/composables/console-filtering.ts` (221, L1); `layouts/shared/console/composables/log-level.ts` (14, L1); **`layouts/shared/console/providers/console-manager.ts`** (39, L1); **`layouts/shared/installation-settings/providers/installation-settings.ts`** (126, L1); `layouts/shared/installation-settings/utils.ts` (31, L1); `layouts/shared/server-settings/providers/server-settings.ts` (24, L1); **`layouts/shared/user-profile/providers/user-profile.ts`** (27, L1); `layouts/shared/files-tab/composables/file-search.ts` (20, L1); `layouts/shared/files-tab/composables/file-selection.ts` (52, L1); `layouts/shared/files-tab/composables/file-sorting.ts` (71, L1)

**UB07** (1,916 lines, 16 files)

`layouts/shared/files-tab/composables/file-undo-redo.ts` (102, L1); **`layouts/shared/files-tab/providers/file-manager.ts`** (82, L1); `layouts/wrapped/settings/language-settings/language-settings-coverage.generated.ts` (536, L1); `composables/file-drop.ts` (217, L2); **`composables/format-bytes.ts`** (39, L2); **`composables/format-number.ts`** (72, L2); `composables/globals.ts` (21, L2); **`composables/how-ago.ts`** (79, L2); **`composables/server-console.ts`** (425, L2); `composables/use-cached-icon.ts` (54, L2); **`composables/use-loading-bar-token.ts`** (43, L2); **`composables/use-loading-state-core.ts`** (61, L2); `composables/use-server-project.ts` (18, L2); **`composables/use-shared-instance-event.ts`** (40, L2); `locales.ts` (11, L2); **`providers/user-preferences.ts`** (116, L2)

**UB08** (2,290 lines, 5 files)

**`utils/common-messages.ts`** (1496, L2); **`utils/game-modes.ts`** (41, L2); **`utils/home-address-notice.ts`** (21, L2); `utils/regions.ts` (53, L2); **`utils/tag-messages.ts`** (679, L2)

**UB09** (1,055 lines, 5 files)

`utils/user-restrictions.ts` (182, L2); **`components/base/buttons/types.ts`** (134, L2); **`components/base/CopyCode.vue`** (43, L2); **`components/base/FloatingActionBar.vue`** (334, L2); `components/base/inputs/ColorPicker.vue` (362, L2)

**UB10** (2,239 lines, 3 files)

`components/base/inputs/DatePicker.vue` (1939, L2); **`components/base/inputs/Input.vue`** (189, L2); **`components/base/inputs/Textarea.vue`** (111, L2)

**UB11** (2,699 lines, 9 files)

**`components/base/IntlFormatted.vue`** (120, L2); **`components/base/LoadingBar.vue`** (100, L2); `components/base/page-header/metadata/page-header-metadata-number-item.vue` (61, L2); `components/base/page-header/metadata/page-header-metadata-tags-item.vue` (33, L2); **`components/base/ReadyTransition.vue`** (98, L2); **`components/floating/TooltipDirective.vue`** (15, L2); **`components/base/icon-editor-modal/editor-catalog.ts`** (519, L2); `components/image-viewer-editor/image-viewer-editor-messages.ts` (53, L2); `components/image-viewer-editor/use-image-editor.ts` (1700, L2)

**UB12** (2,234 lines, 20 files)

**`components/modal/UnknownFileSandboxNotice.vue`** (40, L2); `components/modal/update-all-modal/update-all-modal-messages.ts` (103, L2); `components/modal/update-all-modal/update-all-modal-truncated-project-title.vue` (17, L2); `components/modal/update-all-modal/update-all-modal-truncated-version.vue` (10, L2); `components/project/card/ProjectCardEnvironment.vue` (140, L2); `components/project/EnvironmentTags.vue` (100, L2); **`components/project/ProjectSidebarLinks.vue`** (215, L2); `components/project/ProjectStatusBadge.vue` (86, L2); **`components/project/server/ServerPing.vue`** (69, L2); `components/project/settings/environment/environments.ts` (243, L2); **`components/skin/SkinButton.vue`** (247, L2); **`components/user/AccountSwitchOverlay.vue`** (49, L2); `components/user/UserBadge.vue` (48, L2); **`components/user/UserRoleIcon.vue`** (38, L2); `components/version/VersionChannelIndicator.vue` (66, L2); `composables/skin-rendering/use-skin-preview-scene.ts` (474, L2); `components/flows/creation-flow-modal/components/ModpackUploadProgress.vue` (51, L2); **`components/sharing/invited-players-table/types.ts`** (18, L2); **`composables/server-sharing/invite-link.ts`** (150, L2); `composables/server-sharing/query-options.ts` (70, L2)

**UB13** (1,624 lines, 16 files)

`components/servers/access/events/BasicStringEvent.vue` (140, L2); `components/servers/access/events/UnknownEvent.vue` (25, L2); `components/servers/backups/BackupItem.vue` (63, L2); `components/servers/labels/ServerGameLabel.vue` (53, L2); `components/servers/labels/ServerLoaderLabel.vue` (52, L2); `composables/hosting/backup-interval.ts` (53, L2); `layouts/shared/appearance-settings/components/appearance-settings-theme-selector.vue` (178, L2); `layouts/shared/appearance-settings/components/ProjectLayoutSelector.vue` (76, L2); `layouts/shared/appearance-settings/messages.ts` (108, L2); `layouts/shared/console/components/ConsoleFilterPills.vue` (60, L2); `layouts/shared/installation-settings/components/ContentDiffList.vue` (310, L2); `layouts/shared/browse-tab/components/AdvancedFiltersPersistenceNote.vue` (22, L2); `layouts/shared/files-tab/components/modals/file-validation-messages.ts` (22, L2); **`layouts/shared/files-tab/providers/instance-files.ts`** (294, L2); `layouts/wrapped/hosting/manage/[id]/access/messages.ts` (107, L2); `layouts/wrapped/hosting/manage/backups/slot-card.vue` (61, L2)

**UB14** (1,945 lines, 7 files)

`composables/server-permissions.ts` (65, L3); **`composables/use-generated-icon-src.ts`** (43, L3); **`composables/use-server-icon.ts`** (91, L3); **`providers/popup-notifications.ts`** (301, L3); **`providers/server-context.ts`** (56, L3); **`utils/search.ts`** (1291, L3); `utils/v3-projects.ts` (98, L3)

**UB15** (2,291 lines, 10 files)

**`components/base/Avatar.vue`** (403, L3); `components/base/buttons/button-menu/button-menu.ts` (239, L3); `components/base/buttons/ButtonFrame.vue` (166, L3); `components/base/DropzoneFileInput.vue` (211, L3); `components/base/FileInput.vue` (109, L3); **`components/base/FileTreeSelect.vue`** (731, L3); **`components/base/FormattedTag.vue`** (19, L3); **`components/base/page-header/metadata/page-header-metadata-time-item.vue`** (66, L3); `components/base/PaperChannelBadge.vue` (29, L3); **`components/base/Slider.vue`** (318, L3)

**UB16** (2,205 lines, 20 files)

`components/base/icon-editor-modal/GeneratedIcon.vue` (29, L3); `components/project/card/ProjectCardDate.vue` (50, L3); `components/project/card/ProjectCardStats.vue` (55, L3); **`components/project/ProjectSidebarCompatibility.vue`** (159, L3); **`components/project/server/ServerOnlinePlayers.vue`** (42, L3); `components/project/server/ServerRecentPlays.vue` (36, L3); `components/skin/SkinPreviewRendererImpl.vue` (376, L3); `components/user/UserBadges.vue` (507, L3); `components/version/VersionChannelTag.vue` (44, L3); `components/sharing/invited-players-table/use-invited-players-table.ts` (73, L3); `components/sharing/SharedFilesStorageMeter.vue` (85, L3); `composables/server-sharing/shared-instance.ts` (84, L3); `composables/server-sharing/use-server-invite-link.ts` (87, L3); `components/servers/access/events/ConfigEvent.vue` (142, L3); `components/servers/access/events/ConsoleEvent.vue` (27, L3); `components/servers/access/events/NetworkEvent.vue` (35, L3); `components/servers/access/events/SuspensionEvent.vue` (75, L3); `components/servers/backups/BackupPreviewList.vue` (58, L3); `components/servers/labels/ServerInfoLabels.vue` (58, L3); **`layouts/shared/appearance-settings/layout.vue`** (183, L3)

**UB17** (2,282 lines, 16 files)

**`layouts/shared/console/providers/instance-logs.ts`** (137, L3); `layouts/shared/files-tab/components/FileTableHeader.vue` (130, L3); `layouts/shared/files-tab/components/upload/FileUploadDragAndDrop.vue` (67, L3); **`layouts/shared/content-tab/types.ts`** (196, L3); `composables/content-upload.ts` (69, L4); `composables/server-backups-queue.ts` (141, L4); `composables/server-download.ts` (76, L4); `composables/server-manage-core-runtime.ts` (193, L4); `composables/use-ensure-server-running.ts` (56, L4); `utils/advanced-filter-preferences.ts` (75, L4); `utils/server-search.ts` (536, L4); **`components/base/AvatarGroup.vue`** (152, L4); `components/base/buttons/button-menu/ButtonMenuItem.vue` (184, L4); `components/base/buttons/button-menu/ButtonMenuPanel.vue` (164, L4); **`components/base/buttons/Button.vue`** (35, L4); **`components/base/buttons/ButtonLink.vue`** (71, L4)

**UB18** (1,430 lines, 4 files)

**`components/base/buttons/CheckCircleButton.vue`** (55, L4); `components/base/buttons/FileButton.vue` (106, L4); **`components/base/buttons/IconButton.vue`** (58, L4); **`components/base/Combobox.vue`** (1211, L4)

**UB19** (2,285 lines, 9 files)

`components/base/MultiSelect.vue` (1548, L4); `components/base/TagTagItem.vue` (34, L4); **`components/project/ProjectSidebarCreators.vue`** (149, L4); **`components/project/ProjectSidebarTags.vue`** (59, L4); `components/project/server/ServerModpackContent.vue` (34, L4); `components/search/SearchFilterControl.vue` (240, L4); `components/search/SearchFilterOption.vue` (115, L4); **`components/skin/SkinPreviewRenderer.vue`** (5, L4); **`components/user/UserAvatar.vue`** (101, L4)

**UB20** (2,203 lines, 13 files)

`composables/server-sharing/own-share.ts` (31, L4); `composables/server-sharing/use-server-sharing.ts` (116, L4); `components/servers/access/events/EventEntityLink.vue` (94, L4); `components/servers/icons/ServerIcon.vue` (51, L4); `components/servers/server-header/use-server-power-action.ts` (122, L4); **`layouts/shared/browse-tab/composables/install-logic.ts`** (1039, L4); **`layouts/shared/browse-tab/providers/browse-manager.ts`** (114, L4); `layouts/shared/content-tab/components/ContentCardItemIcon.vue` (91, L4); `layouts/shared/content-tab/components/ContentEnabledFor.vue` (138, L4); `layouts/shared/content-tab/components/managed-content-card/managed-content-card-summary.vue` (107, L4); `layouts/shared/content-tab/composables/content-filtering.ts` (192, L4); `layouts/shared/content-tab/composables/content-selection.ts` (37, L4); `layouts/shared/content-tab/composables/content-sort.ts` (71, L4)

**UB21** (1,571 lines, 10 files)

**`layouts/shared/content-tab/providers/content-manager.ts`** (123, L4); `layouts/shared/content-tab/utils/addon-environment.ts` (72, L4); **`layouts/shared/content-tab/utils/managed-content.ts`** (64, L4); `layouts/wrapped/hosting/manage/[id]/play/use-server-players.ts` (183, L4); **`components/base/Admonition.vue`** (257, L5); `components/base/BaseTerminal.vue` (309, L5); `components/base/buttons/button-menu/ButtonMenuSubmenu.vue` (188, L5); **`components/base/Card.vue`** (62, L5); **`components/base/Chips.vue`** (104, L5); **`components/base/CollapsibleAdmonition.vue`** (209, L5)

**UB22** (2,239 lines, 2 files)

**`components/base/DropdownFilterBar.vue`** (2118, L5); **`components/base/ErrorInformationCard.vue`** (121, L5)

**UB23** (2,636 lines, 5 files)

**`components/base/I18nDebugPanel.vue`** (547, L5); `components/base/Pagination.vue` (214, L5); **`components/base/SegmentedControl.vue`** (154, L5); **`components/base/StackedAdmonitions.vue`** (614, L5); `components/base/TimeFramePicker.vue` (1107, L5)

**UB24** (2,244 lines, 6 files)

**`components/nav/NotificationPanel.vue`** (317, L5); `components/notifications/NotificationToast.vue` (530, L5); `components/image-viewer-editor/toolbar.vue` (92, L5); **`components/modal/NewModal.vue`** (1023, L5); `components/modal/update-all-modal/update-all-modal-version-select.vue` (100, L5); **`components/project/GameAwardsNomineeCard.vue`** (182, L5)

**UB25** (2,254 lines, 11 files)

`components/project/ProjectCombobox.vue` (278, L5); **`components/project/ProjectPageVersions.vue`** (819, L5); `components/project/server/ServerModpackContentCard.vue` (80, L5); **`components/project/server/ServerRegion.vue`** (43, L5); `components/project/TagsOverflow.vue` (29, L5); `components/search/SearchFilterGroup.vue` (86, L5); `components/version/VersionFilterControl.vue` (456, L5); `components/version/VersionSummary.vue` (65, L5); `components/flows/creation-flow-modal/components/curseforge-stage/archive-input.vue` (73, L5); `components/sharing/invite-players-modal/invite-players-modal-user-row.vue` (99, L5); `components/sharing/invite-players-modal/use-invite-players-search.ts` (226, L5)

**UB26** (2,210 lines, 13 files)

**`components/sharing/invited-players-table/index.vue`** (378, L5); `components/sharing/server-invite-link/ServerInviteLinkContent.vue` (143, L5); `components/servers/access/events/BackupEvent.vue` (115, L5); `components/servers/access/events/EventEntityList.vue` (136, L5); `components/servers/access/events/FileEvent.vue` (64, L5); `components/servers/access/events/ModpackEvent.vue` (68, L5); `components/servers/access/events/ServerMetaEvent.vue` (124, L5); `components/servers/SaveBanner.vue` (120, L5); **`components/servers/ServerListing.vue`** (240, L5); `layouts/shared/console/components/ConsoleActionButtons.vue` (98, L5); **`layouts/shared/browse-tab/components/SelectedProjectsFloatingBar.vue`** (140, L5); **`layouts/shared/browse-tab/composables/use-browse-search.ts`** (502, L5); `layouts/shared/browse-tab/composables/use-server-environment-filter.ts` (82, L5)

**UB27** (2,190 lines, 9 files)

`layouts/shared/files-tab/components/editor/EditorFindReplace.vue` (242, L5); `layouts/shared/files-tab/components/editor/FileImageViewer.vue` (172, L5); `layouts/shared/files-tab/components/FileManagerError.vue` (51, L5); `layouts/shared/content-tab/components/ContentSelectionBar.vue` (324, L5); `layouts/shared/content-tab/components/managed-content-card/managed-content-card-footer.vue` (205, L5); `layouts/shared/content-tab/composables/use-inline-backup.ts` (220, L5); **`layouts/shared/content-tab/utils/content-item.ts`** (185, L5); **`layouts/wrapped/settings/AccountProfileSettings.vue`** (490, L5); `layouts/wrapped/settings/language-settings/language-settings-selector.vue` (301, L5)

**UB28** (1,999 lines, 5 files)

`layouts/wrapped/hosting/manage/[id]/onboarding.vue` (171, L5); `layouts/wrapped/hosting/manage/[id]/play/ServerPlayCard.vue` (125, L5); **`components/base/buttons/ContextMenu.vue`** (153, L6); **`components/base/buttons/TeleportOverflowMenu.vue`** (241, L6); `components/base/MarkdownEditorImpl.vue` (1309, L6)

**UB29** (2,036 lines, 7 files)

`components/base/MultiStageModal.vue` (494, L6); **`components/nav/PopupNotificationPanel.vue`** (443, L6); **`components/base/icon-editor-modal/index.vue`** (491, L6); `components/modal/ConfirmLeaveModal.vue` (102, L6); **`components/modal/ConfirmModal.vue`** (136, L6); `components/modal/PhotosensitivityWarningModal.vue` (104, L6); **`components/modal/ShareModal.vue`** (266, L6)

**UB30** (1,888 lines, 4 files)

**`components/modal/TabbedModal.vue`** (789, L6); **`components/modal/UnknownFileWarningModal.vue`** (294, L6); `components/modal/update-all-modal/index.vue` (741, L6); `components/project/card/ProjectCardTags.vue` (64, L6)

**UB31** (2,281 lines, 8 files)

**`components/project/ProjectSidebarDetails.vue`** (509, L6); **`components/project/ProjectSidebarServerInfo.vue`** (240, L6); `components/project/server/ServerDetails.vue` (45, L6); `components/search/SearchDependsOnFilter.vue` (400, L6); **`components/version/index.ts`** (13, L6); `components/version/VersionDependencyItem.vue` (95, L6); **`components/version/VersionPage.vue`** (596, L6); `components/sharing/invite-players-modal/invite-players-modal-invite-link-editor.vue` (383, L6)

**UB32** (2,288 lines, 12 files)

`components/sharing/server-invite-link/ServerInviteLinkModal.vue` (73, L6); `components/servers/access/AuditLogTable.vue` (701, L6); `components/servers/access/events/AddonEvent.vue` (130, L6); `components/servers/admonitions/BackupAdmonition.vue` (384, L6); `components/servers/admonitions/FileOperationAdmonition.vue` (147, L6); `components/servers/admonitions/ShareUpdateAdmonition.vue` (58, L6); `components/servers/admonitions/UploadAdmonition.vue` (66, L6); `components/servers/backups/BackupCreateModal.vue` (178, L6); `components/servers/backups/BackupDeleteModal.vue` (138, L6); `components/servers/backups/BackupRenameModal.vue` (187, L6); `components/servers/backups/BackupRestoreModal.vue` (137, L6); `components/servers/backups/BackupRotationModal.vue` (89, L6)

**UB33** (2,239 lines, 12 files)

`components/servers/ConfigPushPromptModal.vue` (117, L6); `components/servers/InstallingBanner.vue` (232, L6); **`components/servers/ServerEulaModal.vue`** (76, L6); `components/servers/ServerModpackUploadModal.vue` (86, L6); `layouts/shared/sharing-settings/components/active-invites.vue` (186, L6); `layouts/shared/sharing-settings/components/revoke-invite-modal.vue` (66, L6); `layouts/shared/sharing-settings/components/unpublish-modal.vue` (67, L6); `layouts/shared/server-settings/pages/advanced.vue` (207, L6); `layouts/shared/server-settings/pages/properties.vue` (608, L6); `layouts/shared/user-profile/components/edit-user-modal.vue` (315, L6); `layouts/shared/user-profile/components/force-password-reset-modal.vue` (162, L6); `layouts/shared/user-profile/components/lock-user-modal.vue` (117, L6)

**UB34** (2,242 lines, 14 files)

`layouts/shared/user-profile/components/reset-2fa-modal.vue` (134, L6); `layouts/shared/user-profile/components/restrict-user-modal.vue` (385, L6); `layouts/shared/user-profile/components/revoke-sessions-modal.vue` (129, L6); `layouts/shared/browse-tab/components/SelectedProjectsLeaveModal.vue` (81, L6); `layouts/shared/files-tab/components/editor/FileEditor.vue` (419, L6); `layouts/shared/files-tab/components/modals/FileCreateItemModal.vue` (136, L6); `layouts/shared/files-tab/components/modals/FileCreateZipModal.vue` (160, L6); `layouts/shared/files-tab/components/modals/FileDeleteItemModal.vue` (84, L6); `layouts/shared/files-tab/components/modals/FileMoveItemModal.vue` (114, L6); `layouts/shared/files-tab/components/modals/FileRenameItemModal.vue` (110, L6); `layouts/shared/files-tab/components/modals/FileUnsavedChangesModal.vue` (83, L6); `layouts/shared/files-tab/components/modals/FileUploadConflictModal.vue` (145, L6); **`layouts/shared/content-tab/components/modals/ConfirmDisableModal.vue`** (101, L6); `layouts/shared/content-tab/components/modals/ConfirmEnvironmentModal.vue` (161, L6)

**UB35** (2,210 lines, 8 files)

`layouts/shared/content-tab/components/modals/ConfirmRepairModal.vue` (98, L6); **`layouts/shared/content-tab/components/modals/ContentInstallModal.vue`** (585, L6); **`layouts/shared/content-tab/components/modals/InlineBackupCreator.vue`** (155, L6); `layouts/shared/content-tab/composables/use-content-metadata-filters.ts` (404, L6); **`layouts/shared/content-tab/providers/instance-content.ts`** (151, L6); **`layouts/wrapped/settings/AccountSocialSettings.vue`** (498, L6); **`layouts/wrapped/settings/language-settings/index.vue`** (66, L6); `layouts/wrapped/hosting/manage/[id]/access/audit-log-utils.ts` (253, L6)

**UB36** (1,636 lines, 6 files)

**`components/base/buttons/SplitButton.vue`** (88, L7); **`components/base/MarkdownEditor.vue`** (5, L7); `components/project/card/ProjectCard.vue` (424, L7); **`components/project/ProjectPageHeader.vue`** (124, L7); `components/search/SearchSidebarFilter.vue` (577, L7); `components/user/UserPageHeader.vue` (418, L7)

**UB37** (3,328 lines, 17 files)

`components/flows/creation-flow-modal/components/CustomSetupStage.vue` (742, L7); `components/flows/creation-flow-modal/components/FinalConfigStage.vue` (384, L7); `components/flows/creation-flow-modal/components/ImportInstanceStage.vue` (341, L7); `components/flows/creation-flow-modal/components/InviteFriendsStage.vue` (16, L7); `components/flows/creation-flow-modal/components/SelectInstanceStage.vue` (114, L7); `components/flows/creation-flow-modal/components/SetupTypeStage.vue` (388, L7); `components/flows/creation-flow-modal/components/UploadingStage.vue` (30, L7); **`components/flows/creation-flow-modal/creation-flow-context.ts`** (842, L7); `components/flows/creation-flow-modal/server-content.ts` (138, L7); `components/flows/creation-flow-modal/stages/custom-setup-stage.ts` (76, L7); `components/flows/creation-flow-modal/stages/final-config-stage.ts` (71, L7); `components/flows/creation-flow-modal/stages/import-instance-stage.ts` (47, L7); `components/flows/creation-flow-modal/stages/index.ts` (19, L7); `components/flows/creation-flow-modal/stages/invite-friends-stage.ts` (41, L7); `components/flows/creation-flow-modal/stages/select-instance-stage.ts` (26, L7); `components/flows/creation-flow-modal/stages/setup-type-stage.ts` (14, L7); `components/flows/creation-flow-modal/stages/uploading-stage.ts` (39, L7)

**UB38** (2,211 lines, 6 files)

`components/sharing/invite-players-modal/invite-players-content.vue` (366, L7); `components/servers/access/events/parser.ts` (589, L7); `components/servers/edit-server-icon/EditServerIcon.vue` (292, L7); `layouts/shared/sharing-settings/layout.vue` (135, L7); **`layouts/shared/console/layout.vue`** (496, L7); **`layouts/shared/installation-settings/components/ContentDiffModal.vue`** (333, L7)

**UB39** (1,927 lines, 5 files)

`layouts/shared/installation-settings/components/IncompatibleContentModal.vue` (194, L7); `layouts/shared/server-settings/pages/backups.vue` (241, L7); `layouts/shared/server-settings/pages/installation.vue` (868, L7); **`layouts/shared/browse-tab/header.vue`** (189, L7); `layouts/shared/files-tab/components/FileNavbar.vue` (435, L7)

**UB40** (2,547 lines, 9 files)

`layouts/shared/files-tab/components/FileTableRow.vue` (376, L7); **`layouts/shared/content-tab/components/ContentCardItem.vue`** (597, L7); `layouts/shared/content-tab/components/ContentSortMenu.vue` (86, L7); `layouts/shared/content-tab/components/managed-content-card/index.vue` (160, L7); `layouts/shared/content-tab/components/modals/ConfirmDeletionModal.vue` (149, L7); **`layouts/shared/content-tab/components/modals/ConfirmModpackUpdateModal.vue`** (130, L7); `layouts/shared/content-tab/components/modals/ConfirmReinstallModal.vue` (111, L7); **`layouts/shared/content-tab/components/modals/ConfirmUnlinkModal.vue`** (185, L7); **`layouts/shared/content-tab/components/modals/content-updater-modal/index.vue`** (753, L7)

**UB41** (2,068 lines, 9 files)

`layouts/wrapped/hosting/manage/backups/history-table.vue` (398, L7); `components/image-viewer-editor/controls.vue` (324, L8); `components/project/ProjectList.vue` (107, L8); **`components/flows/creation-flow-modal/index.vue`** (133, L8); **`components/flows/creation-flow-modal/server-install.ts`** (46, L8); **`components/sharing/invite-players-modal/index.vue`** (54, L8); **`components/sharing/SharedFilesPublishModal.vue`** (375, L8); `components/servers/sharing/ServerShareUnlinkModal.vue` (53, L8); `layouts/shared/installation-settings/composables/use-installation-form.ts` (578, L8)

**UB42** (2,014 lines, 5 files)

`layouts/shared/server-settings/pages/general.vue` (418, L8); `layouts/shared/server-settings/pages/sharing.vue` (44, L8); **`layouts/shared/browse-tab/layout.vue`** (473, L8); **`layouts/shared/browse-tab/sidebar.vue`** (329, L8); **`layouts/shared/files-tab/layout.vue`** (750, L8)

**UB43** (2,019 lines, 5 files)

`layouts/shared/content-tab/components/ContentCardTable.vue` (571, L8); `layouts/shared/content-tab/components/modals/ContentDependencyWarningModal.vue` (371, L8); `layouts/wrapped/hosting/manage/[id]/access/audit-log.ts` (429, L8); **`layouts/wrapped/hosting/manage/backups/index.vue`** (467, L8); **`layouts/wrapped/hosting/manage/overview.vue`** (181, L8)

**UB44** (2,246 lines, 5 files)

`components/image-viewer-editor/editor.vue` (581, L9); **`components/servers/onboarding/index.vue`** (205, L9); `components/servers/ServerSettingsModal.vue` (182, L9); `components/servers/sharing/ServerSharePushModal.vue` (85, L9); **`layouts/shared/installation-settings/layout.vue`** (1193, L9)

**UB45** (1,898 lines, 2 files)

**`layouts/shared/user-profile/layout.vue`** (1151, L9); **`layouts/shared/content-tab/components/managed-content-modal/index.vue`** (747, L9)

**UB46** (1,529 lines, 2 files)

**`layouts/shared/content-tab/layout.vue`** (1440, L9); **`layouts/wrapped/hosting/manage/[id]/access/access.vue`** (89, L9)

**UB47** (1,673 lines, 3 files)

**`components/image-viewer-editor/index.vue`** (307, L10); `composables/server-sharing/use-server-share-review.ts` (239, L10); **`layouts/wrapped/hosting/manage/content.vue`** (1127, L10)

**UB48** (1,895 lines, 5 files)

`components/servers/admonitions/ServerPanelAdmonitions.vue` (451, L11); `components/servers/server-header/PanelServerActionButton.vue` (218, L11); **`layouts/wrapped/hosting/manage/[id]/play/play.vue`** (356, L11); **`layouts/wrapped/hosting/manage/files.vue`** (241, L11); **`layouts/wrapped/hosting/manage/root.vue`** (629, L12)

## Appendix B. App unit file lists

Path under `apps/app-frontend/src/` (lines). Unit-ordered.

**A1 Platform, helpers, config** (2,254 lines, 44 files)

`assets/icons/index.js` (3); `config.ts` (25); `directives/overlayScrollbars.ts` (37); `helpers/account-appearance.ts` (29); `helpers/analytics.ts` (178); `helpers/auth.js` (74); `helpers/cache.js` (108); `helpers/error-reporting.ts` (105); `helpers/errors.ts` (11); `helpers/friends.ts` (193); `helpers/import.js` (50); `helpers/jre.ts` (43); `helpers/logs.js` (18); `helpers/metadata.js` (11); `helpers/mr_auth.ts` (47); `helpers/native-drag-drop.ts` (48); `helpers/onboarding-checklist.ts` (9); `helpers/process.js` (27); `helpers/project-links.ts` (83); `helpers/reports.ts` (25); `helpers/settings.ts` (91); `helpers/startup-debug.ts` (41); `helpers/state.ts` (53); `helpers/tags.js` (28); `helpers/user-campaigns.ts` (7); `helpers/user-preferences.ts` (17); `helpers/users.ts` (77); `helpers/utils.js` (96); `i18n.config.ts` (79); `platform/adapters/file-download.ts` (101); `platform/adapters/icon-cache.ts` (57); `platform/adapters/local-file-upload.ts` (32); `platform/dialog.ts` (48); `platform/dialogs.ts` (9); `platform/files.ts` (13); `platform/local.ts` (65); `platform/modrinth-client.ts` (73); `platform/opener.ts` (8); `platform/ops.ts` (114); `platform/os.ts` (34); `platform/window.ts` (9); `plugins/i18n-debug.ts` (49); `plugins/i18n.ts` (21); `utils/app-messages.ts` (8)

**A2 Instance helpers and composables** (3,022 lines, 22 files)

`composables/instances/use-managed-content-policy.ts` (124); `composables/macCssFix.js` (10); `composables/use-app-event.ts` (18); `composables/use-app-settings.ts` (69); `composables/use-error.js` (36); `composables/use-image-thumbnail.ts` (14); `composables/use-instance-metadata-refresh.ts` (87); `composables/use-quick-instance-limit.ts` (32); `composables/use-theme.ts` (139); `composables/useInstanceConsole.ts` (36); `composables/users/use-user-query.ts` (18); `helpers/game-options.ts` (87); `helpers/install.ts` (339); `helpers/instance-groups.ts` (43); `helpers/instance.ts` (807); `helpers/shared-instance-errors.ts` (298); `helpers/skins.ts` (178); `helpers/synced-options.ts` (66); `helpers/synced-packs.ts` (70); `helpers/worlds.ts` (525); `shared/composables/use-cached-server-icon.ts` (9); `shared/composables/use-copy-as-paste.ts` (17)

**A5 Instance shared data: contexts, queries, linked servers** (2,131 lines, 31 files)

`components/ui/download-manager/shared-instance-publishes.ts` (81); `components/ui/library/running-processes.ts` (28); `features/cores/use-cores.ts` (48); `features/instances/launch-state.ts` (42); `features/instances/linked-server/queries.ts` (42); `features/instances/linked-server/use-linked-server.ts` (134); `features/instances/queries.ts` (18); `features/instances/settings-modal/instance-settings-context.ts` (15); `features/instances/worlds/world-pins.ts` (51); `features/java/queries.ts` (52); `features/library/hidden-instances/queries.ts` (15); `features/library/hidden-instances/use-hidden-instances.ts` (115); `features/library/hidden-instances/use-hidden-library-instances.ts` (25); `features/library/library-instance.ts` (32); `features/library/messages.ts` (42); `features/library/shared-instances/queries.ts` (145); `features/library/shared-instances/removal.ts` (23); `features/library/shared-instances/types.ts` (16); `features/library/shared-instances/use-owned-shared-instance-limit.ts` (28); `features/library/shared-instances/use-shared-instance-library-sync.ts` (64); `features/library/shared-instances/use-shared-instance-owners.ts` (61); `features/library/shared-instances/use-uninstalled-shared-instances.ts` (103); `features/sandbox/enable-instance-sandbox.ts` (15); `features/sandbox/queries.ts` (12); `features/sandbox/use-offer-sandbox.ts` (25); `features/servers/instance-server-source.ts` (29); `features/servers/linked-servers.ts` (231); `features/servers/queries.ts` (68); `pages/instance/instance-context.ts` (34); `pages/instance/query-options.ts` (176); `pages/instance/shared-instance-context.ts` (361)

**A3 Providers (provide/inject, setup)** (2,247 lines, 18 files)

`providers/app-events.ts` (16); `providers/app-notifications.ts` (48); `providers/app-popup-notifications.ts` (30); `providers/app-update.ts` (171); `providers/content-install.ts` (1109); `providers/download-progress.ts` (29); `providers/instance-backup.ts` (26); `providers/onboarding-checklist.ts` (59); `providers/server-install.ts` (389); `providers/setup/app-events.ts` (59); `providers/setup/auth.ts` (50); `providers/setup/file-drop.ts` (59); `providers/setup/file-picker.ts` (76); `providers/setup/image-viewer-editor.ts` (17); `providers/setup/instance-import.ts` (46); `providers/setup/tags.ts` (28); `providers/setup/user-country.ts` (16); `providers/setup/user-preferences.ts` (19)

**A4 Runtime: route loading, breadcrumbs, crash** (695 lines, 9 files)

`app/runtime/use-app-loading-state.ts` (104); `app/runtime/use-route-loading.ts` (135); `app/runtime/use-viewport-scroll-restore.ts` (111); `features/crash/crash-screen.vue` (47); `features/crash/index.ts` (62); `shared/breadcrumbs/context.ts` (58); `shared/breadcrumbs/create-breadcrumb-manager.ts` (123); `shared/breadcrumbs/index.ts` (8); `shared/breadcrumbs/use-breadcrumb.ts` (47)

**SH1 Sidebar, title bar, tray, nav** (1,854 lines, 11 files)

`app/shell/sidebar/index.vue` (161); `app/shell/title-bar/action-bar.vue` (306); `app/shell/title-bar/breadcrumbs.vue` (152); `app/shell/title-bar/index.vue` (94); `app/shell/title-bar/instance-tray.ts` (53); `app/shell/title-bar/instance-tray.vue` (218); `app/shell/title-bar/window-controls.vue` (121); `components/ui/NavButton.vue` (87); `components/ui/ProgressBar.vue` (42); `components/ui/QuickInstanceSwitcher.vue` (497); `components/ui/app-update-button/index.vue` (123)

**SH2 Splash, errors, onboarding, accounts** (1,743 lines, 10 files)

`components/ui/ErrorModal.vue` (408); `components/ui/SplashScreen.vue` (258); `components/ui/minecraft-auth-error-modal/MinecraftAuthErrorModal.vue` (199); `components/ui/minecraft-auth-error-modal/minecraft-auth-errors.ts` (147); `components/ui/minecraft-required-modal/MinecraftRequiredModal.vue` (133); `features/campaigns/pride-fundraiser-banner.vue` (126); `features/minecraft-accounts/accounts-card.vue` (290); `features/minecraft-accounts/context.ts` (16); `features/onboarding/checklist.vue` (158); `features/onboarding/dismissed.ts` (8)

**SH3 Download manager** (2,454 lines, 12 files)

`components/ui/download-manager/debug-info-export.ts` (102); `components/ui/download-manager/download-announcement.ts` (80); `components/ui/download-manager/download-manager-bar.vue` (283); `components/ui/download-manager/download-manager-job.vue` (308); `components/ui/download-manager/download-manager-panel.vue` (141); `components/ui/download-manager/download-transfer.ts` (68); `components/ui/download-manager/external-file-downloads.ts` (103); `components/ui/download-manager/index.vue` (129); `components/ui/download-manager/install-job-progress.ts` (97); `components/ui/download-manager/use-download-bar-state.ts` (88); `components/ui/download-manager/use-download-manager.ts` (621); `components/ui/download-manager/use-install-job-display.ts` (434)

**SH4 Friends, cores, hosting play handler** (1,810 lines, 10 files)

`features/cores/account-required.vue` (43); `features/cores/add-core-modal.vue` (379); `features/cores/choose-core-modal.vue` (68); `features/friends/friends-list/activity.ts` (43); `features/friends/friends-list/index.vue` (425); `features/friends/friends-list/section.vue` (185); `features/friends/use-friends.ts` (163); `features/hosting/play-handler.vue` (60); `features/hosting/prefetch.ts` (41); `features/hosting/use-server-play.ts` (403)

**SH5 Global install/update/delete modals** (2,860 lines, 17 files)

`components/ui/ExportModal.vue` (258); `components/ui/install_flow/AddServerToInstanceModal.vue` (143); `components/ui/install_flow/UnknownPackWarningModal.vue` (79); `components/ui/instance_settings/InstanceIconEditorModal.vue` (83); `components/ui/modal/ConfirmDeleteInstanceModal.vue` (197); `components/ui/modal/ConfirmModalWrapper.vue` (78); `components/ui/modal/InstallToPlayModal.vue` (487); `components/ui/modal/ModalWrapper.vue` (56); `components/ui/modal/ModpackAlreadyInstalledModal.vue` (96); `components/ui/modal/ModrinthAccountRequiredModal.vue` (268); `components/ui/modal/ShareModalWrapper.vue` (51); `components/ui/modal/UpdateToPlayModal.vue` (338); `features/instances/instance-actions/context.ts` (27); `features/instances/instance-actions/instance-action-modals.vue` (54); `features/instances/use-instance-actions.ts` (145); `features/instances/use-instance-menu.ts` (257); `providers/setup/creation-modal.ts` (243)

**SH6 Shared-instance modals and library sync** (2,713 lines, 17 files)

`components/ui/instance/SyncedContentModal.vue` (300); `components/ui/library/instance-group/instance-shared-badge.vue` (59); `components/ui/shared-instances/SharedInstanceAlreadyInstalledModal.vue` (94); `components/ui/shared-instances/SharedInstancePublishModal.vue` (216); `components/ui/shared-instances/SharedInstanceUpdateModal.vue` (156); `components/ui/shared-instances/shared-instance-install-modal/index.vue` (681); `components/ui/shared-instances/shared-instance-install-modal/shared-instance-install-summary.vue` (60); `components/ui/shared-instances/shared-instance-install-modal/use-shared-instance-preview-content.ts` (95); `components/ui/shared-instances/shared-instance-invite-handler/index.vue` (48); `components/ui/shared-instances/shared-instance-invite-handler/shared-instance-invite-parser.ts` (66); `components/ui/shared-instances/shared-instance-invite-handler/shared-instance-invite-types.ts` (34); `components/ui/shared-instances/shared-instance-invite-handler/use-shared-instance-invite-handler.ts` (360); `composables/instances/use-synced-pack-actions.ts` (179); `features/library/shared-instances/actions-context.ts` (35); `features/library/shared-instances/remove-shared-instances-modal.vue` (143); `features/library/shared-instances/shared-instance-modals.vue` (145); `features/library/shared-instances/use-shared-instance-menu.ts` (42)

**SET1 App settings modal, display, language** (1,767 lines, 12 files)

`features/settings/app-settings-modal/context.ts` (8); `features/settings/app-settings-modal/index.vue` (418); `features/settings/display/appearance-settings.vue` (144); `features/settings/display/behavior-settings.vue` (384); `features/settings/display/feature-flag-settings.vue` (81); `features/settings/display/features-settings.vue` (443); `features/settings/display/hidden-instances-settings/index.vue` (54); `features/settings/display/hidden-instances-settings/installed-row.vue` (33); `features/settings/display/hidden-instances-settings/row.vue` (133); `features/settings/display/hidden-instances-settings/shared-row.vue` (34); `features/settings/display/language-settings.vue` (15); `features/settings/settings-actions.ts` (20)

**SET2 Settings: account, defaults, sharing, system, java** (3,007 lines, 23 files)

`features/java/java-selector/detection-modal.vue` (147); `features/java/java-selector/index.vue` (314); `features/java/memory-slider.vue` (56); `features/settings/account/cores-settings.vue` (331); `features/settings/account/privacy-settings.vue` (73); `features/settings/account/profile-settings.vue` (59); `features/settings/account/social-settings.vue` (20); `features/settings/instance-defaults/java-and-memory-settings/index.vue` (132); `features/settings/instance-defaults/java-and-memory-settings/java-installations.vue` (67); `features/settings/instance-defaults/launch-hooks-settings.vue` (156); `features/settings/instance-defaults/sandbox-settings.vue` (23); `features/settings/instance-defaults/use-default-instance-settings.ts` (64); `features/settings/instance-defaults/window-settings.vue` (125); `features/settings/sharing/sharing-settings.vue` (228); `features/settings/sharing/use-shared-storage.ts` (65); `features/settings/system/resource-management-settings/app-directory/change-directory-modal.vue` (228); `features/settings/system/resource-management-settings/app-directory/index.vue` (198); `features/settings/system/resource-management-settings/app-directory/paths.ts` (21); `features/settings/system/resource-management-settings/app-directory/use-app-directory.ts` (81); `features/settings/system/resource-management-settings/app-directory/use-copy-path.ts` (38); `features/settings/system/resource-management-settings/content-storage.vue` (271); `features/settings/system/resource-management-settings/index.vue` (92); `features/settings/system/troubleshooting-settings.vue` (218)

**SET4 Game settings editor (synced options)** (3,699 lines, 10 files)

`features/settings/syncing/game-settings-modal/boolean-control.vue` (29); `features/settings/syncing/game-settings-modal/editors.ts` (167); `features/settings/syncing/game-settings-modal/index.vue` (424); `features/settings/syncing/game-settings-modal/keybind-input.vue` (253); `features/settings/syncing/game-settings-modal/keybinds.ts` (426); `features/settings/syncing/game-settings-modal/languages.ts` (152); `features/settings/syncing/game-settings-modal/messages.ts` (1443); `features/settings/syncing/game-settings-modal/row.vue` (386); `features/settings/syncing/game-settings-modal/use-editor.ts` (293); `features/settings/syncing/game-settings-modal/use-labels.ts` (126)

**SET3 Settings: syncing, sandbox** (2,058 lines, 8 files)

`features/sandbox/sandbox-settings-form/disable-sandbox-modal.vue` (150); `features/sandbox/sandbox-settings-form/index.vue` (338); `features/sandbox/sandbox-settings-form/links.ts` (1); `features/settings/syncing/command-history-modal.vue` (125); `features/settings/syncing/servers-modal.vue` (478); `features/settings/syncing/sync-source-modal.vue` (179); `features/settings/syncing/synced-packs-modal.vue` (151); `features/settings/syncing/syncing-settings.vue` (636)

**INST1 Instance settings modal (general, java, window, hooks)** (1,713 lines, 9 files)

`features/instances/settings-modal/advanced-installation-settings.vue` (74); `features/instances/settings-modal/general-settings.vue` (454); `features/instances/settings-modal/hooks-settings.vue` (215); `features/instances/settings-modal/index.vue` (248); `features/instances/settings-modal/java-settings.vue` (208); `features/instances/settings-modal/sandbox-settings.vue` (74); `features/instances/settings-modal/settings-source-header.vue` (80); `features/instances/settings-modal/use-settings-source.ts` (182); `features/instances/settings-modal/window-settings.vue` (178)

**INST2 Instance settings: installation, synced options, linked server** (2,279 lines, 7 files)

`features/instances/settings-modal/installation-settings.vue` (533); `features/instances/settings-modal/relink-shared-instance/relink-shared-instance-modal.vue` (263); `features/instances/settings-modal/shared-instance-installation-settings-controls.vue` (117); `features/instances/settings-modal/synced-options-settings.vue` (686); `features/servers/core-servers.vue` (297); `features/servers/create-server-from-instance-modal.vue` (135); `features/servers/instance-push-button.vue` (248)

**INST3 Instance layout, header, admonitions** (2,198 lines, 12 files)

`pages/instance/components/admonitions/index.vue` (211); `pages/instance/components/admonitions/linked-server-failed.vue` (35); `pages/instance/components/admonitions/messages.ts` (88); `pages/instance/components/admonitions/shared-instance-owner-update.vue` (28); `pages/instance/components/admonitions/shared-instance-restored.vue` (22); `pages/instance/components/admonitions/shared-instance-stale.vue` (43); `pages/instance/components/admonitions/shared-instance-unavailable.vue` (80); `pages/instance/components/admonitions/shared-instance-wrong-account.vue` (78); `pages/instance/components/admonitions/types.ts` (15); `pages/instance/components/page-header/index.vue` (431); `pages/instance/components/page-header/instance-page-header-server-metadata.vue` (82); `pages/instance/layout.vue` (1085)

**INST4 Instance content tab** (1,921 lines, 1 files)

`pages/instance/content/index.vue` (1921)

**INST5 Instance worlds tab** (2,573 lines, 9 files)

`components/ui/world/WorldItem.vue` (832); `components/ui/world/modal/AddServerModal.vue` (114); `components/ui/world/modal/ConfirmRemoveWorldModal.vue` (182); `components/ui/world/modal/DesyncServerModal.vue` (74); `components/ui/world/modal/EditServerModal.vue` (119); `components/ui/world/modal/EditSingleplayerWorldModal.vue` (130); `components/ui/world/modal/HideFromHomeOption.vue` (17); `components/ui/world/modal/ServerModalBody.vue` (97); `pages/instance/worlds/index.vue` (1008)

**INST6 Instance share tab** (1,450 lines, 11 files)

`pages/instance/share/confirm-revoke-shared-instance-invite-modal.vue` (78); `pages/instance/share/index.vue` (561); `pages/instance/share/shared-instance-invite-links.vue` (147); `pages/instance/share/shared-instance-management-context.ts` (19); `pages/instance/share/shared-instance-members-table.vue` (40); `pages/instance/share/shared-instance-remove-member-modal.vue` (118); `pages/instance/share/shared-instance-share-empty-state.vue` (15); `pages/instance/share/shared-instance-share-types.ts` (15); `pages/instance/share/use-shared-instance-invite-candidates.ts` (105); `pages/instance/share/use-shared-instance-invite-link.ts` (80); `pages/instance/share/use-shared-instance-members.ts` (272)

**INST7 Instance files, logs, history, screenshots tabs** (959 lines, 11 files)

`features/share-history/changes.ts` (89); `features/share-history/share-history.vue` (177); `features/share-history/use-play-instance-server.ts` (33); `features/share-history/use-server-history.ts` (37); `features/share-history/use-share-history.ts` (68); `features/share-history/version-meta.vue` (54); `features/share-history/version-modal.vue` (104); `pages/instance/files/index.vue` (149); `pages/instance/history/index.vue` (118); `pages/instance/logs/index.vue` (119); `pages/instance/screenshots/index.vue` (11)

**HOME1 Library core (page, toolbar, state)** (2,617 lines, 9 files)

`components/ui/library/LibrarySelectionActionBar.vue` (249); `components/ui/library/group-instances-modal.vue` (162); `components/ui/library/index.vue` (407); `components/ui/library/library-toolbar/filter-menu.vue` (130); `components/ui/library/library-toolbar/index.vue` (56); `components/ui/library/library-toolbar/new-group-modal.vue` (170); `components/ui/library/library-toolbar/sort-menu.vue` (91); `components/ui/library/use-library.ts` (1348); `components/ui/library/view-state.ts` (4)

**HOME2 Library instance groups, cards, drag and drop** (1,979 lines, 10 files)

`components/ui/library/instance-group/drag-gather.vue` (99); `components/ui/library/instance-group/drag-preview.vue` (64); `components/ui/library/instance-group/group-action-buttons.vue` (106); `components/ui/library/instance-group/index.vue` (706); `components/ui/library/instance-group/instance-card-view.vue` (118); `components/ui/library/instance-group/instance-card.vue` (313); `components/ui/library/instance-group/instance-group-dnd.vue` (236); `components/ui/library/instance-group/instance-selection-button.vue` (51); `components/ui/library/instance-group/uninstalled-shared-instance-card.vue` (156); `components/ui/library/instance-group/use-instance-drag-gather.ts` (130)

**HOME3 Home page, recent worlds** (1,327 lines, 5 files)

`components/ui/WelcomeScreen.vue` (172); `components/ui/world/InstanceItem.vue` (314); `components/ui/world/RecentWorldsList.vue` (667); `components/ui/world/queries.ts` (36); `pages/Index.vue` (138)

**BROWSE Browse page** (2,489 lines, 3 files)

`platform/adapters/browse/browse-page.vue` (1583); `platform/adapters/browse/server-install-content.ts` (585); `platform/adapters/browse/use-app-server-browse.ts` (321)

**PROJ Project pages and user page** (2,481 lines, 8 files)

`components/ui/InstanceIndicator.vue` (68); `pages/User.vue` (412); `pages/project/Description.vue` (24); `pages/project/Gallery.vue` (132); `pages/project/Index.vue` (1287); `pages/project/Version.vue` (263); `pages/project/Versions.vue` (246); `pages/project/use-project-tags.ts` (49)

**SKIN Skins page** (2,550 lines, 5 files)

`components/ui/skin/BakedSkinButton.vue` (56); `components/ui/skin/EditSkinModal.vue` (550); `components/ui/skin/VirtualSkinSectionList.vue` (578); `features/skins/legacy-preview-storage.ts` (10); `pages/Skins.vue` (1356)

**SHOT Screenshots page** (2,821 lines, 9 files)

`components/ui/screenshots-page/card.vue` (281); `components/ui/screenshots-page/drag-gather.vue` (96); `components/ui/screenshots-page/drag-preview.vue` (71); `components/ui/screenshots-page/group.vue` (243); `components/ui/screenshots-page/index.vue` (1715); `components/ui/screenshots-page/section.vue` (169); `components/ui/screenshots-page/toolbar.vue` (87); `components/ui/screenshots-page/use-screenshot-drag-gather.ts` (130); `pages/Screenshots.vue` (29)

**HOST Servers list and server manage** (337 lines, 9 files)

`platform/adapters/hosting/manage/access-page.vue` (7); `platform/adapters/hosting/manage/backups-page.vue` (9); `platform/adapters/hosting/manage/content-page.vue` (7); `platform/adapters/hosting/manage/files-page.vue` (7); `platform/adapters/hosting/manage/history-page.vue` (80); `platform/adapters/hosting/manage/layout.vue` (191); `platform/adapters/hosting/manage/overview-page.vue` (7); `platform/adapters/hosting/manage/play-page.vue` (11); `platform/adapters/hosting/servers-page.vue` (18)

**ROOT Root: App.vue, main.js, routes.js** (2,533 lines, 4 files)

`App.vue` (2220); `main.js` (73); `providers/setup.ts` (41); `routes.js` (199)

