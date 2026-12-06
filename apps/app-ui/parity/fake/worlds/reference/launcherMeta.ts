// Loader manifests from launcher-meta.modrinth.com, as the JSON text the App fetches. Each entry is a
// Minecraft version and its loader builds, newest first. A + before a build marks it stable; a ~ before
// a version marks it unstable. A version with no builds (Fabric) uses the ${modrinth.gameVersion} row.

const manifest = (loader: string, versions: Readonly<Record<string, string>>) =>
	JSON.stringify({
		gameVersions: Object.entries(versions).map(([id, builds]) => ({
			id: id.replace('~', ''),
			stable: !id.startsWith('~'),
			loaders: builds
				.split(' ')
				.filter(Boolean)
				.map((build) => {
					const id = build.replace('+', '')
					return {
						id,
						url: `https://launcher-meta.modrinth.com/${loader}/v0/versions/${id}.json`,
						stable: build.startsWith('+'),
					}
				}),
		})),
	})

export const forge = manifest('forge', {
	'1.21.10': '60.1.18 60.1.17 60.1.15 60.1.14',
	'1.21.11': '61.2.5 61.2.4 61.2.3 61.2.1',
	'1.21.5': '55.1.18 55.1.17 55.1.16 55.1.14',
	'1.21.6': '56.0.9 56.0.8 56.0.7 56.0.6',
	'1.21.7': '57.0.3 57.0.2 57.0.1 57.0.0',
	'1.21.8': '58.1.26 58.1.25 58.1.24 58.1.22',
	'1.21.9': '59.0.5 59.0.4 59.0.3 59.0.2',
	'26.1': '62.0.9 62.0.8 62.0.5 62.0.4',
	'26.1.1': '63.0.2 63.0.1 63.0.0',
	'26.1.2': '64.1.6 64.1.5 64.1.4 64.1.3',
	'26.2': '65.1.6 65.1.5 65.1.4 65.1.3',
	'26.3': '66.1.9 66.1.8 66.1.5 66.1.4',
})

export const neo = manifest('neo', {
	'1.21.10': '21.10.64 21.10.63 21.10.62-beta 21.10.61-beta',
	'1.21.11': '21.11.48 21.11.45 21.11.44 21.11.42',
	'1.21.5': '21.5.101 21.5.98 21.5.97 21.5.96',
	'1.21.6': '21.6.20-beta 21.6.19-beta 21.6.18-beta 21.6.17-beta',
	'1.21.7': '21.7.25-beta 21.7.24-beta 21.7.23-beta 21.7.22-beta',
	'1.21.8': '21.8.57 21.8.54 21.8.53 21.8.52',
	'1.21.9': '21.9.16-beta 21.9.15-beta 21.9.14-beta 21.9.13-beta',
	'26.1': '26.1.0.19-beta 26.1.0.18-beta 26.1.0.17-beta 26.1.0.16-beta',
	'26.1.1': '26.1.1.15-beta 26.1.1.14-beta 26.1.1.13-beta 26.1.1.11-beta',
	'26.1.2': '26.1.2.130 26.1.2.129 26.1.2.128 26.1.2.127',
	'26.2': '26.2.0.95 26.2.0.94 26.2.0.93 26.2.0.90',
	'26.3': '26.3.0.119 26.3.0.118 26.3.0.117 26.3.0.116',
})

export const fabric = manifest('fabric', {
	'${modrinth.gameVersion}': '+0.20.1 0.20.0 0.19.5 0.19.4',
	'~26.4-rc-1': '',
	'~26.4-pre-3': '',
	'~26.4-pre-2': '',
	'26.3': '',
	'26.2': '',
	'26.1.2': '',
	'26.1.1': '',
	'26.1': '',
	'1.21.11': '',
	'1.21.10': '',
	'1.21.9': '',
	'1.21.8': '',
	'1.21.7': '',
	'1.21.6': '',
	'1.21.5': '',
})
