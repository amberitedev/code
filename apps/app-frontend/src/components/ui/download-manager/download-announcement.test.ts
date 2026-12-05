import { expect, test } from 'vite-plus/test'

import { detectAnnouncement } from './download-announcement'
import type { DownloadManagerJob } from './use-download-manager'

const job = (id: string, status: DownloadManagerJob['status']) =>
	({ id, status }) as DownloadManagerJob
const seen = (active: string[], attention: string[] = []) => ({
	active: new Set(active),
	attention: new Set(attention),
})

test('a task that leaves the active list successfully is announced as finished', () => {
	const lists = { activeJobs: [], attentionJobs: [], completedJobs: [job('a', 'succeeded')] }
	expect(detectAnnouncement(seen(['a']), lists)?.kind).toBe('finished')
})

test('canceled and already finished tasks are not announced', () => {
	const completedJobs = [job('a', 'canceled'), job('b', 'succeeded')]
	expect(
		detectAnnouncement(seen(['a']), { activeJobs: [], attentionJobs: [], completedJobs }),
	).toBeNull()
})

test('a failure outranks a start and a finish in the same update', () => {
	const lists = {
		activeJobs: [job('new', 'running')],
		attentionJobs: [job('old', 'failed'), job('broke', 'interrupted')],
		completedJobs: [job('done', 'succeeded')],
	}
	expect(detectAnnouncement(seen(['done'], ['old']), lists)).toEqual({
		kind: 'failed',
		job: lists.attentionJobs[1],
	})
})

test('a retried task starts again', () => {
	const retried = job('a', 'queued')
	const lists = { activeJobs: [retried], attentionJobs: [], completedJobs: [] }
	expect(detectAnnouncement(seen([], ['a']), lists)).toEqual({ kind: 'started', job: retried })
})
