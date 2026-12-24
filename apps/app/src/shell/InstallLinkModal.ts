import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { ProjectCard } from '@amberite/ui/components/project/card/ProjectCard'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { OpenedInstall } from './opened-installs.ts'

const messages = defineMessages({
	header: { id: 'app.install-link.header', defaultMessage: 'Install {project}' },
	installing: {
		id: 'app.install-link.installing',
		defaultMessage: 'Installing <code>{version}</code> from Modrinth',
	},
	install: { id: 'app.install-link.install', defaultMessage: 'Install' },
})

const Message = UiSchema.TaggedEnum({ ClickedInstall: {}, Hid: {}, Closed: {} })

export const InstallLinkModalEvents = UiSchema.TaggedEnum({
	Install: {},
	/** It finished hiding, after an install too. */
	Closed: {},
})

/**
 * Asks before an install link makes an instance of a modpack. The parent draws it while it is
 * wanted, installs on `Install` and drops it on `Closed`.
 */
export const InstallLinkModal = Html.component({
	name: 'InstallLinkModal',
	props: Schema.Struct({ pack: OpenedInstall.cases.Modpack }),
	model: Schema.Struct({ closing: Schema.Boolean }),
	message: Message,
	events: InstallLinkModalEvents,
	reads: { intl: I18n },
	queries: { project: { query: GetProject, args: ({ props }) => ({ id: props.pack.projectId }) } },
})
	.make({
		init: () => ({ closing: false }),
		update: {
			// Closing takes a moment, in which a second click would install it twice.
			ClickedInstall: ($) =>
				$.model.closing
					? $.model
					: $.evolve({ closing: true }).emit(InstallLinkModalEvents.Install()),
			Hid: ($) => $.evolve({ closing: true }),
			Closed: ($) => ($.model.closing ? $.emit(InstallLinkModalEvents.Closed()) : $.model),
		},
		view: (h, { closing }) => {
			const { intl } = h.reads
			const { pack } = h.props
			const project = AsyncResult.isSuccess(h.queries.project) ? h.queries.project.value : undefined
			return NewModal(h, {
				props: {
					open: !closing,
					header: intl.formatMessage(messages.header, { project: pack.title }),
					maxWidth: '560px',
					width: '560px',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.Closed() },
				slots: {
					body: h.div.class('flex flex-col items-center justify-center gap-3').children(
						// The card links to the page under the modal, so following it closes the modal.
						h.div
							.class('w-full')
							.on('click', Message.Hid())
							.children(
								ProjectCard(h, {
									key: 'project',
									intl,
									link: AppRoute.Description.href({ params: { id: pack.projectId } }),
									iconUrl: pack.iconUrl,
									tintBy: pack.projectId,
									title: pack.title,
									...(project === undefined
										? {}
										: {
												summary: project.description,
												tags: project.categories,
												allTags: [...project.categories, ...project.additionalCategories],
												downloads: project.downloads,
												followers: project.followers,
												date: DateTime.toEpochMillis(project.updated),
												dateType: 'updated',
											}),
								}),
							),
						h.div.class('flex w-full items-center justify-between gap-3').children(
							h.div.class('markdown-body').children(
								h.p.children(
									IntlFormatted(h, {
										intl,
										messageId: messages.installing,
										values: { version: pack.versionId },
										tags: { code: (chunks) => h.code.children(chunks) },
									}),
								),
							),
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.ClickedInstall())
								.children(intl.formatMessage(messages.install)),
						),
					),
				},
			})
		},
	})
	.pipe(Component.provide(GetProject.layer))
