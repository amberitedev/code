import { afterEach, expect, test, vi } from 'vite-plus/test'

import { fromGithub } from './releases.ts'

afterEach(() => vi.unstubAllGlobals())

const release = (tag_name: string, ...files: string[]) => ({
	tag_name,
	draft: false,
	assets: files.map((name) => ({ name, browser_download_url: `https://files/${name}`, size: 1 })),
})

test('finds the newest stable release with files, however many betas came after it', async () => {
	const pages = [
		Array.from({ length: 100 }, (_, i) => release(`copal-v2.0.0-beta.${i}`, 'copal-linux-x64')),
		[
			// Published, with its files still uploading.
			release('v1.11.0'),
			release('v1.9.0', 'Amberite_1.9.0_x64-setup.exe'),
			release('v1.10.0', 'Amberite_1.10.0_x64-setup.exe'),
			release('copal-v1.2.0', 'copal-linux-x64'),
		],
	]
	vi.stubGlobal('fetch', async (url: string) =>
		Response.json(pages[Number(new URL(url).searchParams.get('page') ?? 1) - 1]),
	)

	const { app, core } = await fromGithub()

	expect(app?.version).toBe('1.10.0')
	expect(app?.files.map((file) => file.name)).toEqual(['Amberite_1.10.0_x64-setup.exe'])
	expect(core?.version).toBe('1.2.0')
})
