import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { PageLayout } from '../shell/page-layout.ts'
import { ShareHistory } from '../sharing/components/ShareHistory.ts'
import { ShareTab } from '../sharing/components/ShareTab.ts'

// PORT: the instance page frame (header and tabs) wraps these once it lands.
const instanceTab = <M, R>(h: Html.H<M>, content: View.Content<M, R>) =>
	PageLayout(h, { main: h.div.class('flex flex-col gap-4 p-6').children(content) })

/** An instance's Share tab, at `/instance/:id/share`. */
export const InstanceSharePage = <M>(
	h: Html.H<M>,
	{ instanceId }: { readonly instanceId: string },
) => instanceTab(h, ShareTab(h, { key: instanceId, props: { instanceId } }))

/** The versions an instance pushed to its share, at `/instance/:id/history`. */
export const InstanceHistoryPage = <M>(
	h: Html.H<M>,
	{ instanceId }: { readonly instanceId: string },
) =>
	instanceTab(
		h,
		ShareHistory(h, { key: instanceId, props: { where: { _tag: 'Local' }, instanceId } }),
	)
