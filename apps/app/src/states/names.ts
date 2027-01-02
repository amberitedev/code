import type { ContentNames, ContentRow } from '@amberite/contracts/engine'

type Project = NonNullable<ContentNames['project']>
type Owner = NonNullable<ContentNames['owner']>

const cdn = (path: string) => `https://cdn.modrinth.com/data/${path}`
const project = (
	id: string,
	slug: string,
	title: string,
	icon: string,
	license: string,
	categories: ReadonlyArray<string>,
): Project => ({
	id,
	slug,
	title,
	icon_url: cdn(`${id}/${icon}`),
	license: { id: license, name: license },
	categories,
	additional_categories: [],
})
const user = (id: string, name: string, github: number): Owner => ({
	id,
	name,
	avatar_url: `https://avatars.githubusercontent.com/u/${github}?v=4`,
	type: 'user',
})
const organization = (id: string, name: string, icon: string): Owner => ({
	id,
	name,
	avatar_url: cdn(`${id}/${icon}`),
	type: 'organization',
})
const caffeine = organization(
	'LjcZDkRW',
	'CaffeineMC',
	'41f468b9ae0e9dba7dbff48d81cdeb301c6f5830_96.webp',
)

/** What an engine saves of the projects below, by project. */
const PROJECTS: Readonly<Record<string, Pick<ContentNames, 'project' | 'owner' | 'environment'>>> =
	{
		AANobbMI: {
			project: project(
				'AANobbMI',
				'sodium',
				'Sodium',
				'295862f4724dc3f78df3447ad6072b2dcd3ef0c9_96.webp',
				'LicenseRef-Polyform-Shield-1.0.0',
				['optimization'],
			),
			owner: caffeine,
			environment: 'client_only',
		},
		gvQqBUqZ: {
			project: project(
				'gvQqBUqZ',
				'lithium',
				'Lithium',
				'bcc8686c13af0143adf4285d741256af824f70b7_96.webp',
				'LGPL-3.0-only',
				['optimization'],
			),
			owner: caffeine,
			environment: 'client_or_server',
		},
		YL57xq9U: {
			project: project(
				'YL57xq9U',
				'iris',
				'Iris Shaders',
				'18d0e7f076d3d6ed5bedd472b853909aac5da202_96.webp',
				'LGPL-3.0-only',
				['decoration', 'optimization'],
			),
			owner: user('v7k4QluE', 'coderbot', 22_420_959),
			environment: 'client_only',
		},
		mOgUt4GM: {
			project: project(
				'mOgUt4GM',
				'modmenu',
				'Mod Menu',
				'5a20ed1450a0e1e79a1fe04e61bb4e5878bf1d20.png',
				'MIT',
				['utility'],
			),
			owner: organization(
				'ASjenmjH',
				'Terraformers',
				'c25c6d0b9a4e31a2d7b956ba2b0bb3b490924f26.png',
			),
			environment: 'client_only',
		},
		w0TnApzs: {
			project: project(
				'w0TnApzs',
				'faithful-32x',
				'Faithful 32x',
				'e8403d1fb2f55321ae74402c1e8c90a3a5670856.png',
				'LicenseRef-Faithful-License',
				['32x', 'vanilla-like'],
			),
			owner: organization(
				'vFa9n1mn',
				'Faithful Resource Pack',
				'970b316d257df155b4517c474393d7250dc7d6b9.png',
			),
			environment: 'client_only',
		},
		HVnmMxH1: {
			project: project(
				'HVnmMxH1',
				'complementary-reimagined',
				'Complementary Shaders - Reimagined',
				'79cb7c8123bbc54945305b2ebad6b8881efdf5f8_96.webp',
				'LicenseRef-Custom',
				['colored-lighting', 'vanilla-like'],
			),
			owner: user('O8iu3LjK', 'EminGT', 52_270_338),
			environment: 'client_only',
		},
		P7dR8mSH: {
			project: project('P7dR8mSH', 'fabric-api', 'Fabric API', 'icon.png', 'Apache-2.0', [
				'library',
			]),
			owner: user('JZA4dW8o', 'modmuss50', 4_324_090),
			environment: 'client_or_server',
		},
		uXXizFIs: {
			project: project(
				'uXXizFIs',
				'ferrite-core',
				'FerriteCore',
				'222a126f26f8f9ae1eb339f3b767677f18bff31f_96.webp',
				'MIT',
				['optimization', 'utility'],
			),
			owner: user('cXzLZ8YY', 'malte0811', 10_406_104),
			environment: 'client_or_server',
		},
	}

/** The number of each version below, and when it came out. */
const VERSIONS: Readonly<Record<string, readonly [number: string, published: string]>> = {
	'89KWO2YP': ['mc1.21.1-0.8.14-fabric', '2026-12-08T00:27:04Z'],
	N08Z8wog: ['mc1.21.1-0.15.4-fabric', '2026-06-27T17:11:51Z'],
	XQJtuOTA: ['mc1.21.1-0.15.3-fabric', '2026-03-10T22:02:18Z'],
	bAo1Qhte: ['1.8.14-beta.1+1.21.1-fabric', '2026-06-13T15:56:42Z'],
	zsoi0dso: ['1.8.8+1.21.1-fabric', '2025-02-20T15:04:02Z'],
	'6lgOkclV': ['11.0.5', '2026-09-24T19:00:03Z'],
	ruZOIEZE: ['1.21.1-june-2026', '2026-06-19T17:18:46Z'],
	fokAwHpM: ['r5.10.1', '2026-12-03T19:11:47Z'],
	xAFIszFy: ['0.116.19+1.21.1', '2026-12-04T14:24:17Z'],
	'5SwzqWUu': ['0.116.18+1.21.1', '2026-11-09T15:02:24Z'],
	sOzRw3CG: ['7.0.3-fabric', '2026-01-25T12:59:45Z'],
}

/** `row` with the names an engine has saved for its file. */
export const withNames = (row: ContentRow): ContentRow => {
	const { saved: _, ...unnamed } = row
	const names = PROJECTS[row.project_id ?? '']
	const version = VERSIONS[row.version_id ?? '']
	if (names === undefined || version === undefined || row.version_id === null) return unnamed
	const [version_number, date_published] = version
	return {
		...unnamed,
		saved: {
			...names,
			version: { id: row.version_id, version_number, date_published, file_name: row.file_name },
		},
	}
}
