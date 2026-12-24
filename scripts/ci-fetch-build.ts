#!/usr/bin/env node

// Prints the newest `dev-build-windows` artifact of `main` (dev-programs.yml), which a run starts
// from. One connection gives about 13 MB/s, so parts come over several at once, and in memory: the
// runner's disk is slow, and unpacking needs all of it.

import * as NodeEvents from 'node:events'

const PART = 32 * 1024 * 1024
const AT_ONCE = 12
const MAX_SIZE = 4 * 1024 ** 3
/** The download link GitHub gives works for a minute. */
const LINK_MS = 40_000

const { GH_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY } = process.env
const artifacts = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/artifacts`
const headers = { authorization: `Bearer ${GH_TOKEN}` }

type Artifact = {
	readonly expired: boolean
	readonly id: number
	readonly size_in_bytes: number
	readonly workflow_run: {
		readonly head_branch: string
		readonly head_repository_id: number
		readonly repository_id: number
	}
}

const listed = await fetch(`${artifacts}?name=dev-build-windows&per_page=100`, { headers })
if (!listed.ok) throw new Error(`Listing artifacts: ${listed.status}`)
const found = ((await listed.json()) as { artifacts: ReadonlyArray<Artifact> }).artifacts.find(
	({ expired, workflow_run: run }) =>
		!expired &&
		run.head_branch === 'main' &&
		// A fork can have a `main` too.
		run.head_repository_id === run.repository_id,
)
if (!found) throw new Error('main has no build to start from')
const { id, size_in_bytes: size } = found
// Each build keeps what the one before it left, such as crates of old versions.
if (size > MAX_SIZE) throw new Error("main's build has grown too large to start from")

let link: { readonly url: Promise<string>; readonly at: number } | undefined
function currentLink(): Promise<string> {
	if (!link || Date.now() - link.at > LINK_MS) {
		const url = fetch(`${artifacts}/${id}/zip`, { headers, redirect: 'manual' }).then(
			(response) => response.headers.get('location') ?? '',
		)
		link = { url, at: Date.now() }
	}
	return link.url
}

async function part(start: number): Promise<Buffer> {
	const range = `bytes=${start}-${Math.min(start + PART, size) - 1}`
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await fetch(await currentLink(), { headers: { range } })
			if (response.status !== 206) throw new Error(`${range}: ${response.status}`)
			return Buffer.from(await response.arrayBuffer())
		} catch (error) {
			if (attempt === 4) throw error
			link = undefined
		}
	}
}

const coming: Promise<Buffer>[] = []
for (let start = 0; start < size || coming.length > 0;) {
	while (coming.length < AT_ONCE && start < size) {
		coming.push(part(start))
		start += PART
	}
	if (!process.stdout.write(await coming.shift()!)) await NodeEvents.once(process.stdout, 'drain')
}
