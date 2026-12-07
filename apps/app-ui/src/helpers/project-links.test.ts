import { expect, it } from 'vite-plus/test'

import { mergeUrlQuery, parseModrinthLink } from './project-links.ts'

it('opens the project pages the App has from a Modrinth link', () => {
	const page = (href: string) => {
		const link = parseModrinthLink(href)
		return link && `${link.slug}${link.pathSuffix}`
	}
	expect(page('https://modrinth.com/mod/sodium')).toBe('sodium')
	expect(page('https://www.modrinth.com/Modpack/fabulous/Gallery')).toBe('fabulous/gallery')
	expect(page('https://modrinth.com/mod/sodium/version/1.0')).toBe('sodium/version/1.0')
	expect(page('https://modrinth.com/mod/sodium/changelog')).toBeNull()
	expect(page('https://modrinth.com/user/someone')).toBeNull()
	expect(page('https://modrinth.com/mod')).toBeNull()
	expect(page('https://example.com/mod/sodium')).toBeNull()
	expect(page('not a link')).toBeNull()
})

it("keeps the route's search and takes the link's, a repeated key as a list", () => {
	const url = new URL('https://modrinth.com/mods?g=1.21&l=fabric&l=quilt')
	expect(mergeUrlQuery({ q: 'sodium', g: '1.20' }, url)).toEqual({
		q: 'sodium',
		g: '1.21',
		l: ['fabric', 'quilt'],
	})
})
