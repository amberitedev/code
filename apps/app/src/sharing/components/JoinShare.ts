import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { JoinPreview, JoinSource, ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import { type IconConfig, SandboxMode } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { getIconSymbolAsset } from '@amberite/ui/components/base/icon-editor-modal/editor-catalog'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { Table } from '@amberite/ui/components/base/Table'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { UnknownFileSandboxNotice } from '@amberite/ui/components/modal/UnknownFileSandboxNotice'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import ArrowRightToLineIcon from '@modrinth/assets/icons/arrow-right-to-line.svg?view'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import ShieldCheckIcon from '@modrinth/assets/icons/shield-check.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { SecureRandom } from 'effect/crypto'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { InstallToPlayCard } from '../../content/components/InstallToPlayCard.ts'
import { ManagedContentModal } from '../../content/components/ManagedContentModal.ts'
import { drawnIcon } from '../../playing/components/DrawnIcon.ts'
import { drawIconFile } from '../../playing/icons.ts'
import { enableSandbox, offersSandbox } from '../../playing/sandbox.ts'
import { AppRoute } from '../../routes.ts'
import { ShareFailed, shareFailed, shareFailedNotification } from '../share-errors.ts'

const messages = defineMessages({
	header: { id: 'app.modal.install-to-play.header', defaultMessage: 'Install to play' },
	inviteWarning: {
		id: 'app.modal.install-to-play.invite-warning',
		defaultMessage:
			'This invite was created by another Amberite user, not Amberite. Only accept invites from people you trust.',
	},
	inviteWarningFrom: {
		id: 'app.modal.install-to-play.invite-warning-with-creator',
		defaultMessage:
			'This invite was created by <creator>{username}</creator>, not Amberite. Only accept invites from people you trust.',
	},
	ownNote: {
		id: 'app.modal.install-to-play.owner-install-note',
		defaultMessage:
			"This downloads the latest version you pushed. Changes on other installations that you haven't pushed won't be included.",
	},
	unknownFiles: {
		id: 'app.modal.install-to-play.unknown-files-warning',
		defaultMessage: 'Unknown files warning',
	},
	unknownFilesDescription: {
		id: 'app.modal.install-to-play.shared-instance-unknown-files-description',
		defaultMessage:
			'This shared instance contains files that aren’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
	unrecognizedFiles: {
		id: 'app.modal.install-to-play.unrecognized-files',
		defaultMessage: 'Unrecognized files',
	},
	reviewedFiles: {
		id: 'app.modal.install-to-play.reviewed-files',
		defaultMessage: "Files that aren't published to Modrinth aren't reviewed.",
	},
	installAnyway: {
		id: 'app.modal.install-to-play.install-anyway',
		defaultMessage: 'Install anyway',
	},
	sandboxAndInstall: {
		id: 'app.modal.install-to-play.sandbox-and-install',
		defaultMessage: 'Sandbox and install',
	},
	dontInstall: {
		id: 'app.modal.install-to-play.external-files-dont-install',
		defaultMessage: "Don't install",
	},
	mods: {
		id: 'app.modal.install-to-play.mod-count',
		defaultMessage: '{count, plural, one {# mod} other {# mods}}',
	},
	install: { id: 'app.modal.install-to-play.install-button', defaultMessage: 'Install' },
	installAndNext: {
		id: 'app.modal.install-to-play.install-and-review-next',
		defaultMessage: 'Install & review next',
	},
	skip: { id: 'app.modal.install-to-play.skip-button', defaultMessage: 'Skip' },
	headerOfMany: {
		id: 'app.modal.install-to-play.queue-header',
		defaultMessage: 'Install to play ({current} of {total})',
	},
	contents: {
		id: 'app.modal.install-to-play.shared-instance-content',
		defaultMessage: 'Shared instance content',
	},
	alreadyInstalledHeader: {
		id: 'app.instance.shared-instance-already-installed.header',
		defaultMessage: 'Shared instance already installed',
	},
	alreadyInstalled: {
		id: 'app.instance.shared-instance-already-installed.body',
		defaultMessage:
			'This shared instance is already installed as <bold>{instanceName}</bold>. Are you sure you want to install another copy?',
	},
	goToInstance: {
		id: 'app.instance.shared-instance-already-installed.instance',
		defaultMessage: 'Instance',
	},
	installAnother: {
		id: 'app.instance.shared-instance-already-installed.install-anyway',
		defaultMessage: 'Install anyway',
	},
})

const Message = UiSchema.TaggedEnum({
	ChangedPreview: {},
	/** `sandbox`: with the sandbox on for the new instance. */
	ClickedInstall: { sandbox: Schema.Boolean },
	ClickedInstallAnyway: {},
	ClickedViewContents: {},
	ClosedContents: {},
	ClickedSkip: {},
	Hid: {},
})

export const JoinShareEvents = UiSchema.TaggedEnum({
	/** The user wants it. The parent installs it, since the modal closes at the click. */
	Accepted: { preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	/** With `review`: the user passes on this one, or it could not be loaded. */
	Skipped: {},
	/** `deleted`: the share is gone, so its invite leads nowhere. */
	Closed: { deleted: Schema.Boolean },
})

/**
 * Draws the icon its owner made in the icon editor, which a share carries as its settings alone, to
 * a file. Null when it can't be drawn, as the share still installs without one.
 */
export const drawShareIcon = (fs: FileSystem.FileSystem, config: IconConfig) => {
	const symbol = getIconSymbolAsset(config.symbol)
	if (symbol === undefined) return Effect.succeed(null)
	return drawIconFile(fs, config, symbol).pipe(
		Effect.tapError((cause) => Effect.logError("Could not draw the share's icon", cause)),
		Effect.orElseSucceed(() => null),
	)
}

/** Unknown files named in the notification that refuses an install. */
const MAX_NAMED = 3

/**
 * The version of the share `shown` is a preview of, refused when it has unknown files `shown`
 * lacks. An invite's preview is only its owner's word, and they may have pushed since. The share is
 * the one the accept just answered with, so this asks the backend nothing.
 */
const checkedVersion = Effect.fn('sharing/checkedVersion')(function* (
	engine: Engine['Service'],
	shown: typeof ShareJoinPreview.success.Type,
) {
	const { sharedInstanceId, name } = shown
	const actual = yield* engine.GetSharedInstanceInstallPreview({ sharedInstanceId, name })
	const hidden = actual.externalFiles
		.filter(
			(file) =>
				!shown.externalFiles.some(
					({ fileName, fileType }) => fileName === file.fileName && fileType === file.fileType,
				),
		)
		.map((file) => file.fileName)
	if (hidden.length) {
		const more = hidden.length > MAX_NAMED ? ', …' : ''
		return yield* new ShareFailed({
			kind: 'unknownFiles',
			reason: hidden.slice(0, MAX_NAMED).join(', ') + more,
		})
	}
	return actual.version
})

/**
 * Accepts the invite and starts installing the share's latest version as a new instance. Answers
 * that instance's id. With `sandbox` it turns the sandbox on for it.
 */
export class InstallShare extends Command.Service<InstallShare>()('sharing/InstallShare', {
	args: { source: JoinSource, preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	success: Schema.String,
	error: ShareFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const fs = yield* FileSystem.FileSystem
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
					const version = yield* checkedVersion(engine, preview)
					const { instanceIconConfig } = preview
					const instanceIconUrl =
						preview.instanceIconUrl ??
						(instanceIconConfig && (yield* drawShareIcon(fs, instanceIconConfig)))
					yield* engine.CreateSharedInstanceDiscard({
						instanceId,
						sharedInstanceId,
						version,
						name: preview.name,
						managerId: preview.managerId,
						serverManagerName: preview.serverManagerName,
						serverManagerIconUrl: preview.serverManagerIconUrl,
						instanceIconUrl,
						instanceIconConfig,
					})
					if (sandbox) yield* enableSandbox(engine, instanceId)
					return instanceId
				}).pipe(Effect.mapError(shareFailed))
		}),
	).pipe(Layer.provide(SecureRandom.layerWebCrypto))
}

/** Whether an install with unknown files offers the sandbox, for an instance with its own `mode`. */
export class SandboxOffered extends Query.Service<SandboxOffered>()('sharing/SandboxOffered', {
	args: { mode: Schema.NullOr(SandboxMode) },
	success: Schema.Boolean,
	staleTime: 0,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ mode }) =>
					offersSandbox(desktop, mode).pipe(Effect.orElseSucceed(() => false)),
		),
	)
}

type Review = { readonly current: number; readonly total: number } | undefined

const turnOf = (review: Review) => review?.current ?? 1

/**
 * Joining a share from an invite: what it would install, or that the user has it already. It opens
 * once it knows, or says why it can't. The parent draws it while it is wanted, installs on
 * `Accepted` and drops it on `Closed`.
 */
export const JoinShareNoDeps = Html.component({
	name: 'JoinShare',
	props: Schema.Struct({
		source: JoinSource,
		/** Who sent it, when the parent knows and `source` doesn't. */
		inviter: Schema.optional(
			Schema.Struct({ name: Schema.String, avatar: Schema.NullOr(Schema.String) }),
		),
		/**
		 * Which of how many shares this is, for a parent that asks about several in turn. The last one
		 * stays shown until the next is loaded, so keep the same `key`.
		 */
		review: Schema.optional(Schema.Struct({ current: Schema.Number, total: Schema.Number })),
	}),
	model: Schema.Struct({
		shown: Schema.NullOr(
			Schema.Struct({ source: JoinSource, turn: Schema.Number, preview: JoinPreview }),
		),
		installAnyway: Schema.Boolean,
		viewing: Schema.Boolean,
		closing: Schema.Boolean,
	}),
	message: Message,
	events: JoinShareEvents,
	reads: { intl: I18n },
	queries: {
		preview: {
			query: ShareJoinPreview,
			args: ({ props }) => ({ source: props.source }),
			onChange: () => Message.ChangedPreview(),
		},
		sandbox: { query: SandboxOffered, args: () => ({ mode: null }) },
		settings: { query: WatchClientSettings, args: () => ({}) },
	},
}).make({
	init: () => ({ shown: null, installAnyway: false, viewing: false, closing: false }),
	update: {
		ChangedPreview: ($) => {
			const { preview } = $.queries
			const { source, review } = $.props
			const turn = turnOf(review)
			if ($.model.closing || $.model.shown?.turn === turn) return $.model
			if (AsyncResult.isSuccess(preview))
				return $.evolve({
					shown: { source, turn, preview: preview.value },
					installAnyway: false,
					viewing: false,
				})
			if (!AsyncResult.isFailure(preview)) return $.model
			const failed = Option.match(AsyncResult.error(preview), {
				onNone: () => ({ kind: 'other' as const, reason: causeMessage(preview.cause) }),
				onSome: shareFailed,
			})
			return $.send(Notifications, shareFailedNotification($.reads.intl, failed)).emit(
				review === undefined
					? JoinShareEvents.Closed({ deleted: failed.kind === 'deleted' })
					: JoinShareEvents.Skipped(),
			)
		},
		ClickedInstall: ($, { sandbox }) => {
			const { shown, closing } = $.model
			// Closing takes a moment, in which a second click would install it twice.
			if (closing || shown?.turn !== turnOf($.props.review)) return $.model
			const accepted = $.emit(JoinShareEvents.Accepted({ preview: shown.preview, sandbox }))
			return $.props.review === undefined
				? accepted.evolve({ closing: true }).emit(JoinShareEvents.Closed({ deleted: false }))
				: accepted
		},
		ClickedSkip: ($) =>
			$.model.shown?.turn === turnOf($.props.review) ? $.emit(JoinShareEvents.Skipped()) : $.model,
		ClickedInstallAnyway: ($) => $.evolve({ installAnyway: true }),
		ClickedViewContents: ($) => $.evolve({ viewing: true }),
		ClosedContents: ($) => $.evolve({ viewing: false }),
		Hid: ($) => $.evolve({ closing: true }).emit(JoinShareEvents.Closed({ deleted: false })),
	},
	view: (h, model) => {
		const { shown } = model
		if (shown === null) return h.div.class('contents')
		const { intl } = h.reads
		const t = intl.formatMessage
		const { review } = h.props
		const { source, preview } = shown
		const { installed } = preview
		const many = review !== undefined && review.total > 1
		const loadingNext = shown.turn !== turnOf(review)
		const inviter = h.props.inviter ?? preview.inviter
		const owned = source._tag === 'Joined' && source.share.owned
		const warns = !owned && preview.externalFiles.length > 0
		const offer = h.queries.sandbox
		// Until it is known whether the sandbox can be offered, the plain warning stands.
		const offerSandbox = AsyncResult.isSuccess(offer) && offer.value
		const icon = drawnIcon(h, preview.instanceIconConfig, preview.name)
		const iconUrl = preview.instanceIconUrl ?? preview.iconUrl
		const settings = h.queries.settings
		const skipsWarnings = AsyncResult.isSuccess(settings) && settings.value.skipNonEssentialWarnings
		const asksForCopy = installed !== null && !model.installAnyway && !skipsWarnings
		const cancel = Button(h, { type: 'outlined' })
			.on('click', Message.Hid())
			.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton))
		const body = h.div.class('flex w-full flex-col gap-6').children(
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
			InstallToPlayCard(h, {
				intl,
				icon:
					icon === undefined
						? Avatar(h, {
								key: 'icon',
								props: {
									src: iconUrl,
									alt: preview.name,
									size: '56px',
									noShadow: true,
									padTransparentCorners: true,
									class: '!rounded-2xl',
								},
							})
						: h.div.class('size-14 shrink-0 overflow-hidden rounded-2xl').children(icon),
				name: preview.name,
				details: [
					`${formatLoaderLabel(preview.loader)} ${preview.gameVersion}`,
					...(preview.modCount > 0 ? [t(messages.mods, { count: preview.modCount })] : []),
				].join(' · '),
				onView: Message.ClickedViewContents(),
			}),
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
				many
					? Button(h, { type: 'outlined', disabled: loadingNext })
							.on('click', Message.ClickedSkip())
							.children(ArrowRightToLineIcon(h).attr('aria-hidden', 'true'), t(messages.skip))
					: !warns && cancel,
				warns &&
					Button(h, {
						type: 'quiet',
						color: offerSandbox ? undefined : 'orange',
						disabled: loadingNext,
					})
						.on('click', Message.ClickedInstall({ sandbox: false }))
						.children(t(messages.installAnyway)),
				warns &&
					offerSandbox &&
					Button(h, { type: 'colored', color: 'brand', disabled: loadingNext })
						.on('click', Message.ClickedInstall({ sandbox: true }))
						.children(
							ShieldCheckIcon(h).attr('aria-hidden', 'true'),
							t(messages.sandboxAndInstall),
						),
				warns &&
					!offerSandbox &&
					!many &&
					Button(h, { type: 'colored', color: 'brand' })
						.on('click', Message.Hid())
						.children(BanIcon(h).attr('aria-hidden', 'true'), t(messages.dontInstall)),
				!warns &&
					Button(h, { type: 'colored', color: 'brand', disabled: loadingNext })
						.on('click', Message.ClickedInstall({ sandbox: false }))
						.children(
							DownloadIcon(h).attr('aria-hidden', 'true'),
							t(many && shown.turn < review.total ? messages.installAndNext : messages.install),
						),
			),
		)
		return h.div.class('contents').children(
			installed !== null &&
				NewModal(h, {
					key: 'installed',
					props: {
						open: asksForCopy && !model.closing,
						header: t(messages.alreadyInstalledHeader),
						fade: 'warning',
						maxWidth: '500px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
					slots: {
						body: h.p.class('m-0 text-secondary').children(
							IntlFormatted(h, {
								intl,
								messageId: messages.alreadyInstalled,
								values: { instanceName: installed.name },
								tags: {
									bold: (chunks) => h.span.class('font-medium text-contrast').children(...chunks),
								},
							}),
						),
						actions: h.div.class('flex justify-end gap-2').children(
							cancel,
							ButtonLink(h, {
								href: AppRoute.InstanceContent.href({ params: { id: installed.id } }),
							})
								.on('click', Message.Hid())
								.children(t(messages.goToInstance), RightArrowIcon(h).attr('aria-hidden', 'true')),
							Button(h, { type: 'colored', color: 'orange' })
								.on('click', Message.ClickedInstallAnyway())
								.children(DownloadIcon(h).attr('aria-hidden', 'true'), t(messages.installAnother)),
						),
					},
				}),
			NewModal(h, {
				key: 'install',
				props: {
					open: !asksForCopy && !model.closing,
					header: many
						? t(messages.headerOfMany, { current: shown.turn, total: review.total })
						: t(messages.header),
					maxWidth: '544px',
					width: '544px',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: { body },
			}),
			ManagedContentModal(h, {
				key: 'contents',
				props: {
					open: model.viewing,
					source: {
						_tag: 'NotInstalled',
						versionIds: preview.contentVersionIds,
						externalFiles: preview.externalFiles,
					},
					title: t(messages.contents),
					sourceName: preview.name,
					sourceIconUrl: iconUrl,
				},
				onEmit: { Closed: () => Message.ClosedContents() },
			}),
		)
	},
})

export const JoinShare = JoinShareNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(ShareJoinPreview.layer, SandboxOffered.layer, WatchClientSettings.layer),
	),
)
