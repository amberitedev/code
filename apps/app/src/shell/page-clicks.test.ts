import { expect, test } from 'vite-plus/test'

import { modrinthLink } from './page-clicks.ts'

const project = { _tag: 'Project', slug: 'sodium', page: 'Description', version: null }

test.each([
	['https://modrinth.com/mod/sodium', project],
	['https://www.modrinth.com/Project/sodium/', project],
	['https://modrinth.com/mod/sodium/versions', { ...project, page: 'Versions' }],
	['https://modrinth.com/mod/sodium/version/0.6.0', { ...project, version: '0.6.0' }],
	[
		'https://modrinth.com/user/jellysquid3/mods',
		{ _tag: 'User', user: 'jellysquid3', projectType: 'mods' },
	],
])('%s opens in the App', (href, link) => {
	expect(modrinthLink(href)).toMatchObject(link)
})

test.each([
	'https://modrinth.com/mod/sodium/settings',
	'https://modrinth.com/organization/caffeinemc',
	'https://modrinth.com/mods',
	'https://example.com/mod/sodium',
])('%s opens in the browser', (href) => {
	expect(modrinthLink(href)).toBeNull()
})
