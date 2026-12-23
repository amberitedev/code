import { GetProject, GetVersion } from '@amberite/client-runtime/queries/modrinth'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import ReportIcon from '@modrinth/assets/icons/report.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ServerInstall } from '../install.ts'
import { InstallToPlayCard } from './InstallToPlayCard.ts'
import { ManagedContentModal } from './ManagedContentModal.ts'

const messages = defineMessages({
	contentHeader: {
		id: 'app.modal.install-to-play.managed-content.modpack-header',
		defaultMessage: 'Modpack content',
	},
	header: { id: 'app.modal.install-to-play.header', defaultMessage: 'Install to play' },
	sharedInstance: {
		id: 'app.modal.install-to-play.shared-instance',
		defaultMessage: 'Shared instance',
	},
	mods: {
		id: 'app.modal.install-to-play.mod-count',
		defaultMessage: '{count, plural, one {# mod} other {# mods}}',
	},
	install: { id: 'app.modal.install-to-play.install-button', defaultMessage: 'Install' },
	viewContents: {
		id: 'app.modal.install-to-play.view-contents',
		defaultMessage: 'View contents',
	},
	unavailable: {
		id: 'app.modal.install-to-play.unavailable-header',
		defaultMessage: "This server's modpack isn't available",
	},
	unavailableDescription: {
		id: 'app.modal.install-to-play.unavailable-description',
		defaultMessage:
			"The modpack version this server uses can't be downloaded right now. It may be unpublished or under review. Try again later, or contact the server owner.",
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedInstall: {},
	ClickedView: {},
	ClosedView: {},
	Hid: {},
	Closed: {},
})

export const InstallToPlayModalEvents = UiSchema.TaggedEnum({
	Install: {},
	/** It finished hiding, after an install too. */
	Closed: {},
})

/**
 * Asks before a server project no instance plays is installed. The parent draws it while it is
 * wanted, installs on `Install` and drops it on `Closed`.
 */
export const InstallToPlayModalNoDeps = Html.component({
	name: 'InstallToPlayModal',
	props: Schema.Struct({ install: ServerInstall }),
	model: Schema.Struct({ closing: Schema.Boolean, viewing: Schema.Boolean }),
	message: Message,
	events: InstallToPlayModalEvents,
	reads: { intl: I18n },
	queries: {
		pack: {
			query: GetProject,
			args: ({ props: { install } }) =>
				install.content.kind === 'modpack' ? { id: install.content.projectId } : undefined,
		},
		version: {
			query: GetVersion,
			args: ({ props: { install } }) =>
				install.content.kind === 'modpack' ? { id: install.content.versionId } : undefined,
		},
	},
}).make({
	init: () => ({ closing: false, viewing: false }),
	update: {
		// Closing takes a moment, in which a second click would install it twice.
		ClickedInstall: ($) =>
			$.model.closing
				? $.model
				: $.evolve({ closing: true }).emit(InstallToPlayModalEvents.Install()),
		ClickedView: ($) => $.evolve({ viewing: true }),
		ClosedView: ($) => $.evolve({ viewing: false }),
		Hid: ($) => $.evolve({ closing: true }),
		Closed: ($) => ($.model.closing ? $.emit(InstallToPlayModalEvents.Closed()) : $.model),
	},
	view: (h, { closing, viewing }) => {
		const t = h.reads.intl.formatMessage
		const { install } = h.props
		const { content } = install
		const { pack, version } = h.queries
		const settled =
			content.kind === 'vanilla' ||
			AsyncResult.isFailure(pack) ||
			AsyncResult.isFailure(version) ||
			(AsyncResult.isSuccess(pack) && AsyncResult.isSuccess(version))
		const shown = (() => {
			if (content.kind === 'vanilla')
				return {
					name: install.name,
					iconUrl: install.iconUrl,
					loader: 'vanilla',
					gameVersion: content.recommendedGameVersion ?? content.supportedGameVersions[0],
					mods: 0,
				}
			if (!AsyncResult.isSuccess(pack) || !AsyncResult.isSuccess(version)) return undefined
			return {
				// A server with a modpack of its own names it by its version.
				name: content.projectId === install.projectId ? version.value.name : pack.value.title,
				iconUrl: pack.value.iconUrl ?? null,
				loader: pack.value.loaders[0],
				gameVersion: pack.value.gameVersions[0],
				mods: version.value.dependencies.length,
			}
		})()
		const report = ButtonLink(h, {
			href: `https://modrinth.com/report?item=project&itemID=${install.projectId}`,
			type: 'quiet',
			color: 'red',
			target: '_blank',
		}).children(ReportIcon(h).attr('aria-hidden', 'true'), t(commonMessages.reportButton))
		return h.div.class('contents').children(
			NewModal(h, {
				key: 'modal',
				props: {
					open: settled && !closing,
					header: t(messages.header),
					maxWidth: '544px',
					width: '544px',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.Closed() },
				slots: {
					body:
						shown === undefined
							? h.div.class('flex w-full flex-col gap-6').children(
									Admonition(h, {
										type: 'critical',
										header: t(messages.unavailable),
										body: t(messages.unavailableDescription),
									}).class('shadow-none'),
									h.div
										.class('flex w-full items-center justify-between gap-2')
										.children(
											report,
											Button(h)
												.on('click', Message.Hid())
												.children(
													XIcon(h).attr('aria-hidden', 'true'),
													t(commonMessages.closeButton),
												),
										),
								)
							: h.div.class('flex w-full flex-col gap-6').children(
									h.div.class('flex flex-col gap-2.5').children(
										content.kind === 'modpack' &&
											h.div
												.class('flex items-center justify-between')
												.children(
													h.span
														.class('font-semibold text-contrast')
														.children(t(messages.sharedInstance)),
													Button(h, { type: 'quiet' })
														.on('click', Message.ClickedView())
														.children(
															EyeIcon(h).attr('aria-hidden', 'true'),
															t(messages.viewContents),
														),
												),
										InstallToPlayCard(h, {
											icon: Avatar(h, {
												key: 'icon',
												props: {
													src: shown.iconUrl,
													alt: shown.name,
													size: '56px',
													noShadow: true,
													class: '!rounded-2xl',
												},
											}),
											name: shown.name,
											details: [
												[
													shown.loader === undefined ? '' : formatLoaderLabel(shown.loader),
													shown.gameVersion ?? '',
												]
													.join(' ')
													.trim(),
												...(shown.mods > 0 ? [t(messages.mods, { count: shown.mods })] : []),
											].join(' · '),
										}),
									),
									h.div
										.class('flex w-full items-center justify-between gap-2')
										.children(
											report,
											h.div
												.class('flex items-center gap-2')
												.children(
													Button(h)
														.on('click', Message.Hid())
														.children(
															XIcon(h).attr('aria-hidden', 'true'),
															t(commonMessages.cancelButton),
														),
													Button(h, { type: 'colored', color: 'brand' })
														.on('click', Message.ClickedInstall())
														.children(
															DownloadIcon(h).attr('aria-hidden', 'true'),
															t(messages.install),
														),
												),
										),
								),
				},
			}),
			content.kind === 'modpack' &&
				ManagedContentModal(h, {
					key: 'contents',
					props: {
						open: viewing,
						source: { _tag: 'Version', versionId: content.versionId },
						title: t(messages.contentHeader),
						sourceName: install.name,
						sourceIconUrl: install.iconUrl,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
		)
	},
})

export const InstallToPlayModal = InstallToPlayModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(GetProject.layer, GetVersion.layer)),
)
