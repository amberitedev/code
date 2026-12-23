import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import {
	AccessibleShares,
	type JoinPreview,
	JoinSource,
	ShareJoinPreview,
} from '@amberite/client-runtime/queries/sharing'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { Table } from '@amberite/ui/components/base/Table'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { UnknownFileSandboxNotice } from '@amberite/ui/components/modal/UnknownFileSandboxNotice'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import ArrowRightToLineIcon from '@modrinth/assets/icons/arrow-right-to-line.svg?view'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import ShieldCheckIcon from '@modrinth/assets/icons/shield-check.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { ManagedContentModal } from '../../content/components/ManagedContentModal.ts'
import { ActionFailed } from '../../playing/commands.ts'
import { drawnIcon } from '../../playing/components/DrawnIcon.ts'
import { enableSandbox, offersSandbox } from '../../playing/sandbox.ts'
import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	header: { id: 'sharing.join.header', defaultMessage: 'Install to play' },
	inviteWarning: {
		id: 'sharing.join.invite-warning',
		defaultMessage:
			'This invite was created by another Amberite user, not Amberite. Only accept invites from people you trust.',
	},
	inviteWarningFrom: {
		id: 'sharing.join.invite-warning-from',
		defaultMessage:
			'This invite was created by <creator>{username}</creator>, not Amberite. Only accept invites from people you trust.',
	},
	ownNote: {
		id: 'sharing.join.own-note',
		defaultMessage:
			"This downloads the latest version you pushed. Changes on other installations that you haven't pushed won't be included.",
	},
	sharedInstance: { id: 'sharing.join.shared-instance', defaultMessage: 'Shared instance' },
	viewContents: { id: 'app.modal.install-to-play.view-contents', defaultMessage: 'View contents' },
	sharedInstanceContent: {
		id: 'app.modal.install-to-play.shared-instance-content',
		defaultMessage: 'Shared instance content',
	},
	unknownFiles: { id: 'sharing.join.unknown-files', defaultMessage: 'Unknown files warning' },
	unknownFilesDescription: {
		id: 'sharing.join.unknown-files-description',
		defaultMessage:
			'This shared instance contains files that aren’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
	unrecognizedFiles: {
		id: 'sharing.join.unrecognized-files',
		defaultMessage: 'Unrecognized files',
	},
	reviewedFiles: {
		id: 'sharing.join.reviewed-files',
		defaultMessage: "Files that aren't published to Modrinth aren't reviewed.",
	},
	installAnyway: { id: 'sharing.join.install-unknown', defaultMessage: 'Install anyway' },
	sandboxAndInstall: {
		id: 'sharing.join.sandbox-and-install',
		defaultMessage: 'Sandbox and install',
	},
	dontInstall: { id: 'sharing.join.dont-install', defaultMessage: "Don't install" },
	mods: { id: 'sharing.join.mods', defaultMessage: '{count, plural, one {# mod} other {# mods}}' },
	install: { id: 'sharing.join.install', defaultMessage: 'Install' },
	installAndNext: { id: 'sharing.join.install-and-next', defaultMessage: 'Install & review next' },
	skip: { id: 'sharing.join.skip', defaultMessage: 'Skip' },
	headerOfMany: {
		id: 'sharing.join.header-of-many',
		defaultMessage: 'Install to play ({current} of {total})',
	},
	loading: { id: 'sharing.join.loading', defaultMessage: 'Loading the shared instance…' },
	alreadyInstalled: {
		id: 'sharing.join.already-installed',
		defaultMessage: 'You already have {name} installed. Installing again makes a second copy.',
	},
	goToInstance: { id: 'sharing.join.go-to-instance', defaultMessage: 'Go to instance' },
	installAnother: { id: 'sharing.join.install-anyway', defaultMessage: 'Install anyway' },
	failed: { id: 'sharing.join.failed', defaultMessage: 'Could not install the shared instance' },
})

const Message = UiSchema.TaggedEnum({
	/** `sandbox`: with the sandbox on for the new instance. */
	ClickedInstall: { sandbox: Schema.Boolean },
	ClickedInstallAnyway: {},
	ClickedSkip: {},
	ViewedContents: { open: Schema.Boolean },
	Hid: {},
})

export const JoinShareEvents = UiSchema.TaggedEnum({
	/** The user wants it. The parent installs it, since the modal closes at the click. */
	Accepted: { preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	/** With `review`: the user passes on this one. */
	Skipped: {},
	/** `deleted`: the share is gone, so its invite leads nowhere. */
	Closed: { deleted: Schema.Boolean },
})

/** Says why a share did not install, once its modal is gone. */
export const failedShareInstall = (intl: VIntl, reason: string) =>
	NotificationChange.Added({
		notification: { title: intl.formatMessage(messages.failed), text: reason, type: 'error' },
	})

/**
 * Accepts the invite and starts installing the share's latest version as a new instance. Answers
 * that instance's id. With `sandbox` it turns the sandbox on for it.
 */
export class InstallShare extends Command.Service<InstallShare>()('sharing/InstallShare', {
	args: { source: JoinSource, preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	success: Schema.String,
	error: ActionFailed,
	invalidates: () => [AccessibleShares],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const random = yield* SecureRandom.SecureRandom
			return ({ source, preview, sandbox }) =>
				Effect.gen(function* () {
					const { sharedInstanceId } = preview
					const instanceId = `local:${yield* random.uuidV4()}`
					yield* JoinSource.match(source, {
						Link: ({ inviteId }) =>
							engine.AcceptSharedInstanceInvite({ sharedInstanceId, inviteId }),
						Pending: () => engine.AcceptPendingSharedInstanceInvite({ sharedInstanceId }),
						Joined: () => Effect.void,
					})
					yield* engine.CreateSharedInstanceDiscard({
						instanceId,
						sharedInstanceId,
						name: preview.name,
						managerId: preview.managerId,
						serverManagerName: preview.serverManagerName,
						serverManagerIconUrl: preview.serverManagerIconUrl,
						instanceIconUrl: preview.instanceIconUrl,
						instanceIconConfig: preview.instanceIconConfig,
					})
					if (sandbox) yield* enableSandbox(engine, instanceId)
					return instanceId
				}).pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

/** Whether an install with unknown files offers the sandbox. */
class SandboxOffered extends Query.Service<SandboxOffered>()('sharing/SandboxOffered', {
	success: Schema.Boolean,
	staleTime: 0,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () => offersSandbox(desktop).pipe(Effect.orElseSucceed(() => false)),
		),
	)
}

/**
 * Joining a share from an invite: what it would install, or that the user has it already. The
 * parent draws it while it is wanted, installs on `Accepted` and drops it on `Closed`.
 */
export const JoinShareNoDeps = Html.component({
	name: 'JoinShare',
	props: Schema.Struct({
		source: JoinSource,
		/** Who sent it, when the parent knows and `source` doesn't. */
		inviter: Schema.optional(
			Schema.Struct({ name: Schema.String, avatar: Schema.NullOr(Schema.String) }),
		),
		/** Which of how many shares this is, for a parent that asks about several in turn. */
		review: Schema.optional(Schema.Struct({ current: Schema.Number, total: Schema.Number })),
	}),
	model: Schema.Struct({
		installAnyway: Schema.Boolean,
		viewing: Schema.Boolean,
		closing: Schema.Boolean,
	}),
	message: Message,
	events: JoinShareEvents,
	reads: { intl: I18n },
	queries: {
		preview: { query: ShareJoinPreview, args: ({ props }) => ({ source: props.source }) },
		sandbox: { query: SandboxOffered, args: () => ({}) },
	},
}).make({
	init: () => ({ installAnyway: false, viewing: false, closing: false }),
	update: {
		ClickedInstall: ($, { sandbox }) => {
			const preview = $.queries.preview
			// Closing takes a moment, in which a second click would install it twice.
			if ($.model.closing || !AsyncResult.isSuccess(preview)) return $.model
			const accepted = $.emit(JoinShareEvents.Accepted({ preview: preview.value, sandbox }))
			return $.props.review === undefined
				? accepted.evolve({ closing: true }).emit(JoinShareEvents.Closed({ deleted: false }))
				: accepted
		},
		ClickedSkip: ($) => $.emit(JoinShareEvents.Skipped()),
		ViewedContents: ($, { open }) => $.evolve({ viewing: open }),
		ClickedInstallAnyway: ($) => $.evolve({ installAnyway: true }),
		Hid: ($) => {
			const error = AsyncResult.error($.queries.preview)
			const deleted =
				Option.isSome(error) &&
				error.value._tag === 'SharedInstanceUnavailable' &&
				error.value.reason === 'deleted'
			return $.evolve({ closing: true }).emit(JoinShareEvents.Closed({ deleted }))
		},
	},
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const { review } = h.props
		const many = review !== undefined && review.total > 1
		const skip =
			many &&
			Button(h, { type: 'outlined' })
				.on('click', Message.ClickedSkip())
				.children(ArrowRightToLineIcon(h).attr('aria-hidden', 'true'), t(messages.skip))
		/** Whose invite it is, what it installs, and the files in it Modrinth doesn't know. */
		const install = (preview: JoinPreview) => {
			const { source, inviter = preview.inviter } = h.props
			const owned = source._tag === 'Joined' && source.share.owned
			const warns = !owned && preview.externalFiles.length > 0
			const offer = h.queries.sandbox
			// Until it is known whether the sandbox can be offered, the plain warning stands.
			const offerSandbox = AsyncResult.isSuccess(offer) && offer.value
			const icon = drawnIcon(h, preview.instanceIconConfig, preview.name)
			const next = many && review.current < review.total
			return h.div.class('flex w-full flex-col gap-6').children(
				h.p.class('m-0 text-primary').children(
					owned
						? t(messages.ownNote)
						: inviter === null
							? t(messages.inviteWarning)
							: IntlFormatted(h, {
									intl,
									messageId: messages.inviteWarningFrom,
									values: { username: inviter.name },
									tags: {
										creator: (chunks) =>
											h.span
												.class('font-medium text-contrast')
												.children(
													h.span
														.class('mr-1 inline-block align-middle')
														.children(
															UserAvatar(h, { key: 'inviter', src: inviter.avatar, size: '24px' }),
														),
													...chunks,
												),
									},
								}),
				),
				h.div.class('flex flex-col gap-2.5').children(
					h.div.class('flex items-center justify-between').children(
						h.span.class('font-semibold text-contrast').children(t(messages.sharedInstance)),
						Button(h, { type: 'quiet' })
							.on('click', Message.ViewedContents({ open: true }))
							.children(EyeIcon(h).attr('aria-hidden', 'true'), t(messages.viewContents)),
					),
					h.div.class('flex items-center gap-3 rounded-2xl bg-surface-2 p-3').children(
						icon === undefined
							? Avatar(h, {
									key: 'icon',
									props: {
										src: preview.instanceIconUrl ?? preview.iconUrl,
										alt: preview.name,
										size: '56px',
										noShadow: true,
										padTransparentCorners: true,
									},
								})
							: h.div.class('size-14 shrink-0 overflow-hidden rounded-2xl').children(icon),
						h.div
							.class('flex min-w-0 flex-col gap-0.5')
							.children(
								h.span.class('truncate font-semibold text-contrast').children(preview.name),
								h.span
									.class('truncate text-sm font-medium text-secondary')
									.children(
										`${formatLoaderLabel(preview.loader)} ${preview.gameVersion}`,
										preview.modCount > 0 && ` · ${t(messages.mods, { count: preview.modCount })}`,
									),
							),
					),
				),
				warns &&
					Admonition(h, {
						type: 'warning',
						header: t(messages.unknownFiles),
						body: t(messages.unknownFilesDescription),
					}).class('shadow-none'),
				warns &&
					ScrollFade(h, {
						maxHeight: '242px',
						size: '0.5rem',
						class: 'w-full rounded-2xl',
						content: Table(h, {
							columns: [{ key: 'name', label: t(messages.unrecognizedFiles), cellClass: '!h-12' }],
							data: preview.externalFiles
								.map(({ fileName }) => fileName)
								.toSorted((left, right) => left.localeCompare(right))
								.map((name, index) => ({ id: `${index}-${name}`, name })),
							virtualized: true,
							virtualRowHeight: 48,
						}),
					}),
				warns &&
					(offerSandbox
						? UnknownFileSandboxNotice(h, { intl })
						: h.p.class('m-0 text-primary').children(t(messages.reviewedFiles))),
				h.div.class('flex justify-end gap-2').children(
					skip ||
						(!warns &&
							Button(h, { type: 'outlined' })
								.on('click', Message.Hid())
								.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton))),
					warns &&
						Button(h, { type: 'quiet', color: offerSandbox ? undefined : 'orange' })
							.on('click', Message.ClickedInstall({ sandbox: false }))
							.children(t(messages.installAnyway)),
					warns && offerSandbox
						? Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.ClickedInstall({ sandbox: true }))
								.children(
									ShieldCheckIcon(h).attr('aria-hidden', 'true'),
									t(messages.sandboxAndInstall),
								)
						: warns
							? !many &&
								Button(h, { type: 'colored', color: 'brand' })
									.on('click', Message.Hid())
									.children(BanIcon(h).attr('aria-hidden', 'true'), t(messages.dontInstall))
							: Button(h, { type: 'colored', color: 'brand' })
									.on('click', Message.ClickedInstall({ sandbox: false }))
									.children(
										DownloadIcon(h).attr('aria-hidden', 'true'),
										t(next ? messages.installAndNext : messages.install),
									),
				),
			)
		}
		const body = AsyncResult.match(h.queries.preview, {
			onInitial: () => h.p.class('m-0 text-secondary').children(t(messages.loading)),
			onFailure: ({ cause }) =>
				h.div
					.class('flex flex-col gap-6')
					.children(
						Admonition(h, { type: 'critical', body: causeMessage(cause) }).attr('role', 'alert'),
						many && h.div.class('flex justify-end').children(skip),
					),
			onSuccess: ({ value }) =>
				value.installed !== null && !model.installAnyway
					? h.div.class('flex flex-col gap-6').children(
							h.p
								.class('m-0')
								.children(t(messages.alreadyInstalled, { name: value.installed.name })),
							h.div.class('flex justify-end gap-2').children(
								skip,
								Button(h, { type: 'outlined' })
									.on('click', Message.ClickedInstallAnyway())
									.children(t(messages.installAnother)),
								ButtonLink(h, {
									href: AppRoute.InstanceContent.href({ params: { id: value.installed.id } }),
									type: 'colored',
									color: 'brand',
								})
									.on('click', Message.Hid())
									.children(t(messages.goToInstance)),
							),
						)
					: install(value),
		})
		const shown = AsyncResult.isSuccess(h.queries.preview) ? h.queries.preview.value : undefined
		return h.div.class('contents').children(
			NewModal(h, {
				key: 'install',
				props: {
					open: !model.closing,
					header: many ? t(messages.headerOfMany, review) : t(messages.header),
					maxWidth: '544px',
					width: '544px',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: { body },
			}),
			shown !== undefined &&
				ManagedContentModal(h, {
					key: 'contents',
					props: {
						open: model.viewing && !model.closing,
						source: {
							_tag: 'Share',
							versionIds: shown.contentVersionIds,
							externalFiles: shown.externalFiles,
						},
						title: t(messages.sharedInstanceContent),
						sourceName: shown.name,
						sourceIconUrl: shown.instanceIconUrl ?? shown.iconUrl,
					},
					onEmit: { Closed: () => Message.ViewedContents({ open: false }) },
				}),
		)
	},
})

export const JoinShare = JoinShareNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareJoinPreview.layer, SandboxOffered.layer)),
)
