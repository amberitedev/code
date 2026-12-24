import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { Server } from '@amberite/contracts/core'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { SmartClickable } from '@amberite/ui/components/base/SmartClickable'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { Separator } from '@amberite/ui/components/servers/labels/Separator'
import { TagIcon } from '@amberite/ui/components/base/TagIcon'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import GameIcon from '@modrinth/assets/icons/game.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CopyText } from '../../CopyText.ts'
import { AppRoute } from '../../routes.ts'
import { copiedAddress, copyAddressLabel } from '../copiedAddress.ts'
import { joinAddress } from '../servers.ts'
import { ServerIcon } from './ServerIcon.ts'

const messages = defineMessages({
	newLabel: { id: 'servers.listing.new-label', defaultMessage: 'New' },
	serverIconAlt: { id: 'servers.listing.server-icon-alt', defaultMessage: 'Server icon' },
	usingProjectLabel: {
		id: 'servers.listing.using-project-label',
		defaultMessage: 'Using {projectTitle}',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedAddress: { address: Schema.String },
	CopiedAddress: {},
})

/**
 * One server of the list: its icon, name, the pack it uses, what it runs and where to join it. The
 * whole row opens the server, but for its address, which it copies.
 */
export const ServerListing = Html.component({
	name: 'ServerListing',
	props: Schema.Struct({ coreId: Schema.String, coreName: Schema.String, server: Server }),
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
	queries: {
		project: {
			query: GetProject,
			args: ({ props }) =>
				props.server.upstream === null ? undefined : { id: props.server.upstream.projectId },
		},
	},
})
	.make({
		init: () => null,
		update: {
			ClickedAddress: ($, { address }) =>
				$.run(CopyText.make({ text: address }).pipe(Command.map(() => Message.CopiedAddress()))),
			CopiedAddress: ($) => $.send(Notifications, copiedAddress($.reads.intl)),
		},
		view: (h) => {
			const intl = h.reads.intl
			const { server } = h.props
			const configuring = server.needsSetup
			const project = AsyncResult.isSuccess(h.queries.project) ? h.queries.project.value : null
			const loader = server.loader
			const address = joinAddress(server)
			return SmartClickable(h, {
				class: 'smart-clickable:highlight-on-hover [--active-scale:0.985] [--hover-brightness:1.2]',
				clickable: h.a.class('rounded-2xl').attrs({
					href: AppRoute.ServerManageOverview.href({ params: { id: server.serverId } }),
					'aria-label': server.name,
				}),
				children: [
					h.div
						.attr('data-pyro-server-listing', '')
						.class(
							'flex flex-row items-center overflow-x-hidden rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 card-shadow transition-all duration-150',
						)
						.children(
							ServerIcon(h, {
								key: 'icon',
								props: {
									coreId: h.props.coreId,
									coreName: h.props.coreName,
									serverId: server.serverId,
									icon: server.icon,
								},
							}),
							h.div.class('ml-4 flex flex-col gap-1.5').children(
								h.div
									.class('flex flex-row items-center gap-2.5')
									.children(
										h.h2.class('m-0 text-xl font-bold text-contrast').children(server.name),
										configuring &&
											h.div
												.class(
													'flex h-[28px] min-w-0 items-center gap-2 truncate rounded-full border border-solid border-transparent bg-brand-highlight px-2.5 text-sm font-medium text-brand',
												)
												.children(
													SparklesIcon(h).class('size-5 shrink-0 font-semibold'),
													intl.formatMessage(messages.newLabel),
												),
									),
								project !== null &&
									h.div.class('m-0 flex flex-row items-center gap-2 text-sm font-medium').children(
										Avatar(h, {
											key: 'project',
											props: {
												src: project.iconUrl ?? null,
												alt: intl.formatMessage(messages.serverIconAlt),
												size: '20px',
												noShadow: true,
											},
										}),
										intl.formatMessage(messages.usingProjectLabel, {
											projectTitle: project.title,
										}),
									),
								h.div
									.class(
										'flex w-full flex-row flex-wrap items-center gap-2 text-primary *:hidden sm:*:flex',
									)
									.children(
										!configuring &&
											h.div
												.class('min-w-0 flex-none flex-row items-center gap-1.5 first:flex!')
												.children(
													GameIcon(h).attr('aria-hidden', 'true'),
													h.div
														.class(
															'flex min-w-0 flex-row items-center gap-1 truncate text-sm font-medium',
														)
														.children(
															'Minecraft',
															server.gameVersion !== null && h.span.children(server.gameVersion),
														),
												),
										!configuring &&
											loader !== null &&
											h.div
												.class('min-w-0 flex-row items-center gap-2 truncate')
												.children(
													Separator(h),
													h.div
														.class('flex flex-row items-center gap-1.5')
														.children(
															TagIcon(h, { tag: loader, enforceType: 'loader' }),
															h.div
																.class('min-w-0 text-sm font-medium')
																.children(
																	h.span.children(
																		formatLoaderLabel(loader),
																		server.loaderVersion !== null &&
																			h.span.children(` ${server.loaderVersion}`),
																	),
																),
														),
												),
										address !== null &&
											h.div.class('min-w-0 flex-row items-center gap-2 truncate').children(
												!configuring && Separator(h),
												Tooltip(h, {
													key: 'address',
													text: intl.formatMessage(copyAddressLabel),
													trigger: h.button
														.attrs({ type: 'button' })
														.class(
															'smart-clickable:allow-pointer-events flex cursor-pointer flex-row items-center gap-1.5 text-nowrap border-0 bg-transparent p-0 text-sm font-medium text-primary hover:underline',
														)
														.on('click', Message.ClickedAddress({ address }))
														.children(LinkIcon(h).attr('aria-hidden', 'true'), address),
												}),
											),
									),
							),
						),
				],
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(GetProject.layer, CopyText.layer)))
