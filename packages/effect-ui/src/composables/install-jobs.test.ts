import type { InstallJobSnapshot } from '@amberite/contracts/engine'
import { expect, test } from 'vite-plus/test'

import {
	activeInstallJob,
	failedInstallJob,
	listedInstallJobs,
	recordInstallJob,
} from './install-jobs.ts'
import { serverInstallation } from './server-installation-tracker.ts'

const job = (
	job_id: string,
	status: InstallJobSnapshot['status'],
	created: string,
	instance_id = 'survival',
) => ({ job_id, status, created, instance_id }) as InstallJobSnapshot

test("an instance's jobs follow its events, oldest first, and ignore other instances", () => {
	let jobs = recordInstallJob([], job('b', 'running', '2'), 'survival')
	jobs = recordInstallJob(jobs, job('a', 'failed', '1'), 'survival')
	jobs = recordInstallJob(jobs, job('c', 'running', '3', 'creative'), 'survival')
	expect(jobs.map(({ job_id }) => job_id)).toEqual(['a', 'b'])
	expect(activeInstallJob(jobs)?.job_id).toBe('b')

	jobs = recordInstallJob(jobs, job('b', 'interrupted', '2'), 'survival')
	expect(activeInstallJob(jobs)).toBeNull()
	expect(failedInstallJob(jobs)?.job_id).toBe('b')
})

test('a listing replaces the unfinished jobs and keeps the finished ones', () => {
	const jobs = [job('a', 'succeeded', '1'), job('b', 'running', '2')]
	const listed = listedInstallJobs(jobs, [job('c', 'queued', '3')], 'survival')
	expect(listed.map(({ job_id }) => job_id)).toEqual(['a', 'c'])
	expect(failedInstallJob(listed)).toBeNull()
})

test('a server shows its running job, then what the panel began, then a failure until dismissed', () => {
	const running = { ...job('b', 'queued', '2'), progress: null }
	const failed = { ...job('a', 'failed', '1'), error: null }
	const begun = { type: 'local_modpack', filename: 'pack.mrpack' } as const
	expect(
		serverInstallation({ active: running, failed, optimistic: begun, dismissed: [] }),
	).toMatchObject({ id: 'b', status: 'pending', key: begun, source: 'job' })
	expect(
		serverInstallation({ active: null, failed, optimistic: begun, dismissed: [] }),
	).toMatchObject({ id: 'optimistic', source: 'optimistic' })
	expect(
		serverInstallation({ active: null, failed, optimistic: null, dismissed: [] }),
	).toMatchObject({ id: 'a', status: 'failed', error: 'failed' })
	expect(
		serverInstallation({ active: null, failed, optimistic: null, dismissed: ['a'] }),
	).toBeNull()
})
