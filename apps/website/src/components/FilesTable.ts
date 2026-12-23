import type { Html } from 'effect/ui/html'

import { megabytes, osNames, type Release } from '../lib/releases.ts'

export const FilesTable = <M>(h: Html.H<M>, release: Release | null) =>
	release === null
		? h.p.class('files').attr('id', 'files').children('Nothing is released yet.')
		: h.table
				.class('files')
				.attr('id', 'files')
				.children(
					h.thead.class('label').children(h.tr(h.th('System'), h.th('File'), h.th('Size'))),
					h.tbody(
						release.files.map((file) =>
							h.tr
								.key(file.name)
								.children(
									h.td(`${osNames[file.os]} ${file.arch}`),
									h.td(h.a.attr('href', file.url).children(file.name)),
									h.td(megabytes(file.bytes)),
								),
						),
					),
				)
