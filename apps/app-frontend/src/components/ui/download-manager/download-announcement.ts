import { onScopeDispose, type Ref, shallowRef, watch } from 'vue'

import type { DownloadManagerJob } from './use-download-manager'

export type DownloadAnnouncement = {
	kind: 'started' | 'finished' | 'failed'
	job: DownloadManagerJob
}

type JobLists = {
	activeJobs: DownloadManagerJob[]
	attentionJobs: DownloadManagerJob[]
	completedJobs: DownloadManagerJob[]
}

const durations = { started: 2400, finished: 2000, failed: 2800 } satisfies Record<
	DownloadAnnouncement['kind'],
	number
>

/** The most important change since `seen`: a failure, then a finish, then a start. */
export function detectAnnouncement(
	seen: { active: ReadonlySet<string>; attention: ReadonlySet<string> },
	{ activeJobs, attentionJobs, completedJobs }: JobLists,
): DownloadAnnouncement | null {
	const failed = attentionJobs.find((job) => !seen.attention.has(job.id))
	if (failed) return { kind: 'failed', job: failed }
	const finished = completedJobs.find(
		(job) => job.status === 'succeeded' && seen.active.has(job.id),
	)
	if (finished) return { kind: 'finished', job: finished }
	const started = activeJobs.find((job) => !seen.active.has(job.id))
	return started ? { kind: 'started', job: started } : null
}

/** Briefly announces a task that starts, finishes or fails, so the trigger can peek at it. */
export function useDownloadAnnouncement(options: {
	activeJobs: Ref<DownloadManagerJob[]>
	attentionJobs: Ref<DownloadManagerJob[]>
	completedJobs: Ref<DownloadManagerJob[]>
	initialized: Ref<boolean>
}) {
	const announcement = shallowRef<DownloadAnnouncement | null>(null)
	let seen = { active: new Set<string>(), attention: new Set<string>() }
	let hydrated = false
	let timer: ReturnType<typeof setTimeout> | undefined

	function clear() {
		clearTimeout(timer)
		announcement.value = null
	}

	watch(
		[options.activeJobs, options.attentionJobs, options.completedJobs, options.initialized],
		([activeJobs, attentionJobs, completedJobs, initialized]) => {
			const lists = { activeJobs, attentionJobs, completedJobs }
			const next = initialized && hydrated ? detectAnnouncement(seen, lists) : null
			hydrated = initialized
			seen = {
				active: new Set(activeJobs.map((job) => job.id)),
				attention: new Set(attentionJobs.map((job) => job.id)),
			}
			if (next) {
				clear()
				announcement.value = next
				timer = setTimeout(clear, durations[next.kind])
				return
			}
			const current = announcement.value
			const job =
				current &&
				[...activeJobs, ...attentionJobs, ...completedJobs].find((job) => job.id === current.job.id)
			if (current && job) announcement.value = { ...current, job }
		},
		{ immediate: true },
	)
	onScopeDispose(clear)

	return announcement
}
