// The newest stable release of the App and of the Core, read from GitHub when the site is built.
// A page links straight to the files, so a visitor's download costs us no request. Every build
// but a production one uses `sample`, so the pages can be designed before anything is released.

export type Os = 'windows' | 'linux' | 'macos'
export type Arch = 'x64' | 'arm64'

export interface ReleaseFile {
	os: Os
	arch: Arch
	/** What the file is, as a visitor would call it: "Installer", "AppImage". */
	kind: string
	name: string
	url: string
	bytes: number
}

export interface Release {
	version: string
	files: ReleaseFile[]
}

const REPOSITORY = 'amberitedev/code'
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`

type FileRule = Pick<ReleaseFile, 'os' | 'arch' | 'kind'> & { match: RegExp }

interface Product {
	/** Tags of the product's stable releases, capturing the version. */
	tag: RegExp
	files: FileRule[]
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
} satisfies Record<string, Product>

type ProductName = keyof typeof products
export type Releases = Record<ProductName, Release | null>

interface GithubRelease {
	tag_name: string
	draft: boolean
	assets: { name: string; browser_download_url: string; size: number }[]
}

function isRelease(value: unknown): value is GithubRelease {
	return (
		typeof value === 'object' &&
		value !== null &&
		'tag_name' in value &&
		typeof value.tag_name === 'string' &&
		'assets' in value &&
		Array.isArray(value.assets)
	)
}

function newest(product: Product, published: GithubRelease[]): Release | null {
	const [latest] = published
		.filter((release) => !release.draft)
		.flatMap((release) => {
			const version = product.tag.exec(release.tag_name)?.[1]
			if (!version) return []
			const files = product.files.flatMap(({ match, ...file }) => {
				const asset = release.assets.find((asset) => match.test(asset.name))
				return asset
					? [{ ...file, name: asset.name, url: asset.browser_download_url, bytes: asset.size }]
					: []
			})
			// A release whose files are still uploading has nothing to download yet.
			return files.length > 0 ? [{ version, files }] : []
		})
		.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
	return latest ?? null
}

export async function fromGithub(): Promise<Releases> {
	const token = process.env.GITHUB_TOKEN
	const published: GithubRelease[] = []
	// The App, the Core and their betas share one list, so a stable release may be pages back.
	for (let page = 1, last = false; !last; page++) {
		const response = await fetch(
			`https://api.github.com/repos/${REPOSITORY}/releases?per_page=100&page=${page}`,
			{
				headers: {
					Accept: 'application/vnd.github+json',
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
			},
		)
		// A page that names the wrong release is worse than no deploy.
		if (!response.ok) throw new Error(`GitHub answered ${response.status} for the release list`)
		const body: unknown = await response.json()
		if (!Array.isArray(body)) throw new Error('GitHub did not answer with a list of releases')
		published.push(...body.filter(isRelease))
		last = body.length < 100
	}
	return { app: newest(products.app, published), core: newest(products.core, published) }
}

const sampleFile = (product: Product, names: string[], megabytes: number): ReleaseFile[] =>
	product.files.flatMap(({ match, ...file }) => {
		const name = names.find((name) => match.test(name))
		return name
			? [{ ...file, name, url: `${REPOSITORY_URL}/releases`, bytes: megabytes * 1024 * 1024 }]
			: []
	})

const sample: Releases = {
	app: {
		version: '1.0.0',
		files: sampleFile(
			products.app,
			[
				'Amberite_1.0.0_x64-setup.exe',
				'Amberite_1.0.0_amd64.AppImage',
				'Amberite_1.0.0_amd64.deb',
				'Amberite-1.0.0-1.x86_64.rpm',
			],
			14,
		),
	},
	core: {
		version: '1.0.0',
		files: sampleFile(
			products.core,
			['copal-linux-x64', 'copal-linux-arm64', 'copal-windows-x64.exe', 'copal-macos-arm64'],
			22,
		),
	},
}

export const SAMPLE = import.meta.env.MODE !== 'production'
export const releases = SAMPLE ? sample : await fromGithub()

export function megabytes(bytes: number): string {
	return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}

export const osNames = { windows: 'Windows', linux: 'Linux', macos: 'macOS' } satisfies Record<
	Os,
	string
>
