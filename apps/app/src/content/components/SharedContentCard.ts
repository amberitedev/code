import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { GetUsers } from '@amberite/client-runtime/queries/desktop'
import { GetProjectV3 } from '@amberite/client-runtime/queries/modrinth'
import { ShareUpdatePreview } from '@amberite/client-runtime/queries/sharing'
import { SharedInstanceAttachment } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { nameOf } from '@amberite/ui/utils/names'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { ManagedCard } from './ManagedCard.ts'
import { ManagedContentModal } from './ManagedContentModal.ts'

const messages = defineMessages({
	sharedContent: { id: 'content.managed-card.shared-content', defaultMessage: 'Shared content' },
	server: { id: 'content.managed-card.server-suffix', defaultMessage: 'server' },
	updateAvailable: {
		id: 'content.managed-card.update-available',
		defaultMessage: 'Update available',
	},
	updating: { id: 'content.managed-card.updating', defaultMessage: 'Updating...' },
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedUpdate: {},
	ClosedUpdate: {},
	ClickedSettings: {},
})

const SharedContentCardEvents = UiSchema.TaggedEnum({ OpenedInstallation: {} })

/**
 * What a friend's share, a server, or a server project put in this instance, who provides it, and
 * its waiting update. A server project's card shows only once it brings something.
 */
export const SharedContentCard = Html.component({
	name: 'SharedContentCard',
	props: Schema.Struct({
		instanceId: Schema.String,
		name: Schema.String,
		iconPath: Schema.NullOr(Schema.String),
		/** Null for an instance of a server project. */
		share: Schema.NullOr(SharedInstanceAttachment),
		serverProjectId: Schema.NullOr(Schema.String),
		/** The instance installs or updates, so nothing here can be used. */
		updating: Schema.Boolean,
	}),
	model: Schema.Struct({ viewing: Schema.Boolean, reviewing: Schema.Boolean }),
	message: Message,
	events: SharedContentCardEvents,
	reads: { intl: I18n },
	// Leaving ends the update it follows, which then never closes the dialog.
	restore: (model) => ({ ...model, reviewing: false }),
	queries: {
		content: {
			query: LinkedModpackContent,
			args: ({ props: { instanceId, updating } }) =>
				updating ? undefined : { where: { _tag: 'Local' as const }, instanceId },
		},
		owner: {
			query: GetUsers,
			args: ({ props: { share } }) =>
				share === null || share.managerId === null || share.serverManagerName !== null
					? undefined
					: { ids: [share.managerId] },
		},
		preview: {
			query: ShareUpdatePreview,
			args: ({ props: { instanceId, share, updating } }) =>
				updating || share === null ? undefined : { instanceId },
		},
		project: {
			query: GetProjectV3,
			args: ({ props: { serverProjectId } }) =>
				serverProjectId === null ? undefined : { id: serverProjectId },
		},
	},
})
	.make({
		init: () => ({ viewing: false, reviewing: false }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedUpdate: ($) => $.evolve({ reviewing: true }),
			ClosedUpdate: ($) => $.evolve({ reviewing: false }),
			ClickedSettings: ($) => $.emit(SharedContentCardEvents.OpenedInstallation()),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const t = intl.formatMessage
			const { instanceId, name, iconPath, share, updating } = h.props
			const { content, owner, preview, project } = h.queries
			const user = AsyncResult.isSuccess(owner) ? owner.value[0] : undefined
			const listed = AsyncResult.isSuccess(project) ? project.value : undefined
			const server = share === null || share.serverManagerName !== null
			const manager =
				share === null
					? {
							name: listed?.name ?? name,
							iconUrl: listed?.iconUrl ?? null,
							href: AppRoute.Description.href({
								params: { id: h.props.serverProjectId ?? '' },
								search: { i: instanceId },
							}),
						}
					: share.serverManagerName !== null
						? { name: share.serverManagerName, iconUrl: share.serverManagerIconUrl }
						: {
								name: user === undefined ? name : nameOf(user),
								iconUrl: user?.avatarUrl ?? iconPath,
							}
			const disabled = updating || share?.status === 'applying'
			const checked = AsyncResult.isSuccess(preview) ? preview : null
			if (share === null && !(AsyncResult.isSuccess(content) && content.value.length > 0))
				return h.div.class('contents')
			return h.div.class('contents').children(
				ManagedCard(h, {
					intl,
					title: t(messages.sharedContent),
					manager: {
						...manager,
						...(server ? { suffix: t(messages.server) } : { person: true }),
					},
					titleIcon: false,
					content,
					syncedAt: checked === null ? undefined : DateTime.makeUnsafe(checked.timestamp),
					installing: updating,
					disabled,
					onView: Message.ClickedView(),
					onSettings: Message.ClickedSettings(),
					...(disabled || checked?.value?.updateAvailable === true
						? {
								action: {
									label: t(disabled ? messages.updating : messages.updateAvailable),
									icon: DownloadIcon,
									color: 'brand',
									onClick: Message.ClickedUpdate(),
									running: disabled,
								},
							}
						: {}),
				}),
				ManagedContentModal(h, {
					key: 'view',
					props: {
						open: model.viewing,
						source: { _tag: 'Modpack', where: { _tag: 'Local' }, instanceId },
						title: t(messages.sharedContent),
						sourceName: manager.name,
						sourceIconUrl: manager.iconUrl,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
				model.reviewing &&
					UpdateModal(h, {
						key: 'update',
						props: { instanceId },
						onEmit: { Closed: () => Message.ClosedUpdate() },
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LinkedModpackContent.layer,
				GetUsers.layer,
				ShareUpdatePreview.layer,
				GetProjectV3.layer,
			),
		),
	)
