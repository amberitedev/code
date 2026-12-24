import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { detectArch, detectOs, pickFile } from '../lib/platform.ts'
import { Arch, megabytes, Os, osNames, releases, REPOSITORY_URL } from '../lib/releases.ts'
import { AppRoute } from '../routes.ts'

const System = Schema.NullOr(Schema.Struct({ os: Os, arch: Arch }))

const Message = UiSchema.TaggedEnum({ DetectedSystem: { system: System } })

const DetectSystem = Mount.make('DetectSystem', {}, () =>
	Effect.promise(async () => {
		const os = detectOs()
		return os && { os, arch: await detectArch() }
	}),
)

/**
 * The App's download button. The built page links to the full list on `/app`; in the browser it
 * becomes the file for the visitor's system.
 */
export const DownloadButton = Html.component({
	name: 'DownloadButton',
	props: Schema.Struct({ class: Schema.optional(Schema.String) }),
	model: Schema.Struct({ system: System }),
	message: Message,
}).make({
	init: () => ({ system: null }),
	update: { DetectedSystem: ($, { system }) => $.evolve({ system }) },
	view: (h, { system }) => {
		const button = h.a.class('btn', h.props.class)
		const release = releases.app
		if (release === null)
			return h.span
				.class('download')
				.children(
					button.attr('href', `${REPOSITORY_URL}/releases`).children('Releases on GitHub'),
					h.span.class('label').children('Not released yet'),
				)

		const file = system && pickFile(release.files, system)
		const systems = [...new Set(release.files.map(({ os }) => osNames[os]))].join(' and ')
		return h.span
			.class('download')
			.onMount(DetectSystem().pipe(Mount.map((system) => Message.DetectedSystem({ system }))))
			.children(
				button
					.attr('href', file ? file.url : `${AppRoute.App.href()}#files`)
					.children(file ? `Download for ${osNames[file.os]}` : 'Download Amberite'),
				h.span
					.class('label')
					.children(
						file
							? `Version ${release.version}, ${file.kind}, ${megabytes(file.bytes)}`
							: `${systems}. Version ${release.version}`,
					),
			)
	},
})
