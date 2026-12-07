import type { Html } from 'effect/ui/html'

import { CoreServers } from '../../../features/servers/core-servers.ts'

// PORT: shared/breadcrumbs.ts `useRootBreadcrumb` ('Servers', to '/hosting/manage/'), with the shell.
/** The Servers page. */
export const ServersPage = <M>(h: Html.H<M>) => CoreServers(h, {})
