// Reads the newest stable release of the App and of the Core from GitHub. Only `vite.config.ts`
// uses it, when the site is built, so none of this reaches a visitor.
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import type { Release, ReleaseFile, Releases } from './releases.ts'

const REPOSITORY = 'amberitedev/code'

type FileRule = Pick<ReleaseFile, 'os' | 'arch' | 'kind'> & { readonly match: RegExp }

interface Product {
	/** Tags of the product's stable releases, capturing the version. */
	readonly tag: RegExp
	readonly files: ReadonlyArray<FileRule>
}

// The App's names are Tauri's. The Core's are the ones `.github/workflows/copal-release.yml` writes.
const products = {
	app: {
		tag: /^v(\d+\.\d+\.\d+)$/,
		files: [
			{ match: /x64-setup\.exe$/, os: 'windows', arch: 'x64', kind: 'Installer' },
			{ match: /amd64\.AppImage$/, os: 'linux', arch: 'x64', kind: 'AppImage' },
			{ match: /amd64\.deb$/, os: 'linux', arch: 'x64', kind: 'Debian package' },
			{ match: /x86_64\.rpm$/, os: 'linux', arch: 'x64', kind: 'RPM package' },
		],
	},
	core: {
		tag: /^copal-v(\d+\.\d+\.\d+)$/,
		files: [
			{ match: /^copal-linux-x64$/, os: 'linux', arch: 'x64', kind: 'Binary' },
			{ match: /^copal-linux-arm64$/, os: 'linux', arch: 'arm64', kind: 'Binary' },
			{ match: /^copal-windows-x64\.exe$/, os: 'windows', arch: 'x64', kind: 'Binary' },
			{ match: /^copal-macos-arm64$/, os: 'macos', arch: 'arm64', kind: 'Binary' },
		],
	},
} satisfies Record<keyof Releases, Product>

const Published = Schema.Array(
	Schema.Struct({
		tag_name: Schema.String,
		draft: Schema.Boolean,
		assets: Schema.Array(
			Schema.Struct({
				name: Schema.String,
				browser_download_url: Schema.String,
				size: Schema.Number,
			}),
		),
	}),
)
type Published = typeof Published.Type

const newest = (product: Product, published: Published): Release | null =>
	published
		.filter((release) => !release.draft)
		.flatMap((release) => {
			const version = product.tag.exec(release.tag_name)?.[1]
			if (version === undefined) return []
			const files = product.files.flatMap(({ match, ...file }) => {
				const asset = release.assets.find(({ name }) => match.test(name))
				return asset
					? [{ ...file, name: asset.name, url: asset.browser_download_url, bytes: asset.size }]
					: []
			})
			// A release whose files are still uploading has nothing to download yet.
			return files.length > 0 ? [{ version, files }] : []
		})
		.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0] ?? null

const PAGE_SIZE = 100

/** Fails rather than answer without the list: a page that names the wrong release is worse than no deploy. */
export const githubReleases = Effect.gen(function* () {
	const token = yield* Config.option(Config.String('GITHUB_TOKEN'))
	const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
	const published: Array<Published[number]> = []
	// The App, the Core and their betas share one list, so a stable release may be pages back.
	for (let page = 1, last = false; !last; page++) {
		const found = yield* HttpClientRequest.get(
			`https://api.github.com/repos/${REPOSITORY}/releases`,
			{
				urlParams: { per_page: PAGE_SIZE, page },
				headers: {
					Accept: 'application/vnd.github+json',
					...(Option.isSome(token) ? { Authorization: `Bearer ${token.value}` } : {}),
				},
			},
		).pipe(client.execute, Effect.flatMap(HttpClientResponse.schemaBodyJson(Published)))
		published.push(...found)
		last = found.length < PAGE_SIZE
	}
	return {
		app: newest(products.app, published),
		core: newest(products.core, published),
	} satisfies Releases
})

const sample = (product: Product, names: ReadonlyArray<string>, megabytes: number): Release => ({
	version: '1.0.0',
	files: product.files.flatMap(({ match, ...file }) =>
		names
			.filter((name) => match.test(name))
			.map((name) => ({
				...file,
				name,
				url: `https://github.com/${REPOSITORY}/releases`,
				bytes: megabytes * 1024 * 1024,
			})),
	),
})

/** What every build but a production one shows. */
export const sampleReleases: Releases = {
	app: sample(
		products.app,
		[
			'Amberite_1.0.0_x64-setup.exe',
			'Amberite_1.0.0_amd64.AppImage',
			'Amberite_1.0.0_amd64.deb',
			'Amberite-1.0.0-1.x86_64.rpm',
		],
		14,
	),
	core: sample(
		products.core,
		['copal-linux-x64', 'copal-linux-arm64', 'copal-windows-x64.exe', 'copal-macos-arm64'],
		22,
	),
}
