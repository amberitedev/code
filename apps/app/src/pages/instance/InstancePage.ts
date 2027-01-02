import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { FileList } from '../../files/FileList.ts'
import { InstanceFrame, type InstanceTab } from '../../playing/components/InstanceFrame.ts'
import { InstanceLogs } from '../../playing/components/InstanceLogs.ts'
import { InstanceWorlds } from '../../playing/components/InstanceWorlds.ts'
import { Screenshots } from '../../playing/components/Screenshots.ts'
import { InstanceOverview } from '../../servers/components/InstanceOverview.ts'
import { ProvideInstanceSettings } from '../../playing/openInstanceSettings.ts'
import { AppRoute } from '../../routes.ts'
import type { SettingsTab } from '../../settings/message.ts'
import { ShareHistory } from '../../sharing/components/ShareHistory.ts'
import { ShareTab } from '../../sharing/components/ShareTab.ts'
import type { PageFallback } from '../../shell/CrashScreen.ts'
import { PageLayout } from '../../shell/page-layout.ts'
import { InstanceContentTab } from './InstanceContentTab.ts'

type InstanceRoute = Extract<
	typeof AppRoute.Type,
	{
		readonly _tag:
			| 'InstanceOverview'
			| 'InstanceContent'
			| 'InstanceContentFilter'
			| 'InstanceFiles'
			| 'InstanceScreenshots'
			| 'InstanceWorlds'
			| 'InstanceLogs'
			| 'InstanceShare'
			| 'InstanceHistory'
	}
>

/**
 * `/instance/:id` and its tabs: the instance frame, keyed by the instance so switching tabs keeps
 * it, around the tab the route names. Each tab's body is its owner's piece.
 */
export const InstancePage = <M, F>(
	h: Html.H<M>,
	route: InstanceRoute,
	onOpenSettings: (tab: SettingsTab) => M,
	fallback: PageFallback<M, F>,
) => {
	const id = route.params.id
	const tab = <R>(tab: InstanceTab, body: View.Content<M, R>) =>
		PageLayout(h, {
			main: ProvideInstanceSettings(h, {
				key: `instance:${id}`,
				view: () =>
					InstanceFrame(h, {
						fallback,
						props: {
							instanceId: id,
							tab,
							// A type's own address is still the Content tab.
							path:
								route._tag === 'InstanceContentFilter'
									? AppRoute.InstanceContent.href({ params: { id } })
									: AppRoute.print(route),
							openSettings: route._tag === 'InstanceContent' && route.search.settings === 'true',
						},
						onEmit: { OpenAppSettings: ({ tab }) => onOpenSettings(tab) },
						slots: { default: body },
					}),
			}),
		})
	switch (route._tag) {
		case 'InstanceOverview':
			return tab(
				'overview',
				InstanceOverview(h, { key: `overview:${id}`, fallback, props: { instanceId: id } }),
			)
		case 'InstanceContent':
		case 'InstanceContentFilter':
			return tab(
				'content',
				InstanceContentTab(h, {
					key: `content:${id}`,
					fallback,
					props: {
						instanceId: id,
						...(route._tag === 'InstanceContentFilter' ? { projectType: route.params.type } : {}),
					},
				}),
			)
		case 'InstanceFiles':
			return tab(
				'files',
				FileList(h, {
					key: `files:${id}`,
					fallback,
					props: {
						where: { _tag: 'Local' },
						instanceId: id,
						showRefreshButton: true,
						...route.search,
					},
				}),
			)
		case 'InstanceShare':
			return tab('share', ShareTab(h, { key: `share:${id}`, fallback, props: { instanceId: id } }))
		case 'InstanceHistory':
			return tab(
				'history',
				ShareHistory(h, {
					key: `history:${id}`,
					fallback,
					props: { where: { _tag: 'Local' }, instanceId: id },
				}),
			)
		case 'InstanceScreenshots':
			return tab(
				'screenshots',
				Screenshots(h, { key: `screenshots:${id}`, fallback, props: { instanceId: id } }),
			)
		case 'InstanceWorlds':
			return tab(
				'worlds',
				InstanceWorlds(h, {
					key: `worlds:${id}`,
					fallback,
					props: { instanceId: id, highlight: route.search.highlight },
				}),
			)
		case 'InstanceLogs':
			return tab(
				'logs',
				InstanceLogs(h, { key: `logs:${id}`, fallback, props: { instanceId: id } }),
			)
	}
}
