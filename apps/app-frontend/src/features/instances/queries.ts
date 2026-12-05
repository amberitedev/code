import { queryOptions } from '@tanstack/vue-query'

import { getLinkedModpackContentCounts } from '@/helpers/instance'
import { instanceKeys } from '@/pages/instance/query-options'

export const instanceContentKeys = {
	linkedContentCounts: (instanceId: string) =>
		[...instanceKeys.linkedContent(instanceId), 'counts'] as const,
}

export function linkedModpackContentCountsQueryOptions(instanceId: string) {
	return queryOptions({
		queryKey: instanceContentKeys.linkedContentCounts(instanceId),
		networkMode: 'always',
		queryFn: () => getLinkedModpackContentCounts(instanceId),
		staleTime: 30_000,
	})
}
