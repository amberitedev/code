import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import { Session } from '@amberite/client-runtime/session'
import { OpenRequest } from '@amberite/contracts/host'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { UnknownFileWarningModal } from '@amberite/ui/components/modal/UnknownFileWarningModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignInModal } from '../account/components/SignInModal.ts'
import { InstallToInstanceModal } from '../browse/InstallToInstanceModal.ts'
import { StopWarning } from '../content/commands.ts'
import { InstallToPlayModal } from '../content/components/InstallToPlayModal.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import {
	AlreadyInstalled,
	InstallModpack,
	ServerInstall,
	serverInstallOf,
} from '../content/install.ts'
import {
	ActionFailed,
	JoinHostedServer,
	JoinServerProject,
	PlayInstance,
} from '../playing/commands.ts'
import { LaunchErrorModal } from '../playing/components/LaunchErrorModal.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { offersSandbox } from '../playing/sandbox.ts'
import { AppRoute } from '../routes.ts'
import { AddCore } from '../servers/components/AddCore.ts'
import { InstallShare, JoinShare } from '../sharing/components/JoinShare.ts'
import { ShareFailed, shareFailedNotification } from '../sharing/share-errors.ts'
import { takeOpenRequests } from './open-requests.ts'
import { InstallServer, NewInstance } from './new-instance.ts'
import { FindOpenedInstall, InstallModpackFile, OpenedInstall } from './opened-installs.ts'

/** An opened `.mrpack` file Modrinth doesn't fully know, waiting for the user to confirm. */
const UnknownPack = Schema.Struct({
	path: Schema.String,
	fileName: Schema.String,
	externalFiles: Schema.Array(Schema.String),
	/** The App's sandbox is off, so the warning offers to install with it on. */
	offerSandbox: Schema.Boolean,
})

const Message = UiSchema.TaggedEnum({
	OpenedRequest: { request: OpenRequest },
	AllowedRequest: { request: OpenRequest },
	RequestNeedsAccount: { request: OpenRequest },
	SignedInForRequest: {},
	CanceledSignInForRequest: {},
	ChangedAccount: { signedIn: Schema.Boolean },
	FoundInstall: { install: OpenedInstall },
	ClosedInstall: {},
	ModpackAlreadyInstalled: AlreadyInstalled.fields,
	ClickedDuplicate: {},
	ClosedDuplicate: {},
	FoundUnknownPack: { pack: UnknownPack },
	InstallPack: { path: Schema.String, sandbox: Schema.Boolean },
	InstalledAnyway: { path: Schema.String, dontShowAgain: Schema.Boolean },
	ClosedUnknownPack: {},
	ClosedApprove: {},
	AcceptedInvite: {
		inviteId: Schema.String,
		preview: ShareJoinPreview.success,
		sandbox: Schema.Boolean,
	},
	ClosedInvite: {},
	FailedShare: { failed: ShareFailed },
	NoInstancePlays: { projectId: Schema.String },
	FoundServerProject: { install: ServerInstall },
	ConfirmedServerProject: {},
	ClosedServerProject: {},
	JoinedHostedServer: { serverId: Schema.String, instanceId: Schema.NullOr(Schema.String) },
	PlayNeedsMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
	FailedOpening: { detail: Schema.String },
	Ignored: {},
})

/** The opened links this acts on. A feature that acts on a kind itself takes it instead. */
const OPENS = [
	'InstallProject',
	'PlayServerProject',
	'LaunchInstance',
	'PlayHostingServer',
	'InstallVersion',
	'InstallModpackFile',
	'AcceptInvite',
	'ApproveCore',
] as const

/** The opened links that need a signed-in account. */
const NEEDS_ACCOUNT: ReadonlyArray<OpenRequest['_tag']> = [
	'AcceptInvite',
	'ApproveCore',
	'PlayHostingServer',
]

/**
 * Lets an opened link through, or holds it until an account signs in. It asks the host, since the
 * page's session may not have heard from it yet when the App starts from a link.
 */
export class AllowRequest extends Command.Service<AllowRequest>()('shell/AllowRequest', {
	args: { request: OpenRequest },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ request }) =>
					NEEDS_ACCOUNT.includes(request._tag)
						? desktop.WatchAccounts().pipe(
								Stream.runHead,
								Effect.map((accounts) =>
									Option.exists(accounts, ({ signedIn }) => signedIn !== null)
										? Message.AllowedRequest({ request })
										: Message.RequestNeedsAccount({ request }),
								),
								Effect.catchCause(() => Effect.succeed(Message.RequestNeedsAccount({ request }))),
							)
						: Effect.succeed(Message.AllowedRequest({ request })),
		),
	)
}

/**
 * Reads an opened `.mrpack` file before installing it, as the old App did: a pack Modrinth doesn't
 * know, or one that downloads files from elsewhere, waits for the user unless the settings say not
 * to warn.
 */
export class PreviewModpackFile extends Command.Service<PreviewModpackFile>()(
	'shell/PreviewModpackFile',
	{
		args: { path: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Engine, Desktop]),
			([engine, desktop]) =>
				({ path }) =>
					Effect.gen(function* () {
						const preview = yield* engine.PreviewModpackFile({ path })
						const settings = yield* desktop.GetClientSettings()
						const unknown = preview.unknownFile || preview.externalFiles.length > 0
						if (!unknown || !settings.warnOnUnknownModpacks)
							return Message.InstallPack({ path, sandbox: false })
						const fileName = path.split(/[\\/]/).at(-1) ?? path
						const offerSandbox = yield* offersSandbox(desktop)
						return Message.FoundUnknownPack({
							pack: { path, fileName, externalFiles: preview.externalFiles, offerSandbox },
						})
					}).pipe(
						Effect.catch((error) =>
							Effect.succeed(Message.FailedOpening({ detail: error.message })),
						),
					),
		),
	)
}

/** Reads what a play link's server project installs, when no instance plays it. */
export class FindServerProject extends Command.Service<FindServerProject>()(
	'shell/FindServerProject',
	{
		args: { projectId: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ projectId }) =>
					modrinth.api.projectsV3.getProject({ params: { id: projectId } }).pipe(
						Effect.map((project) => {
							const install = serverInstallOf(project)
							return install === null ? Message.Ignored() : Message.FoundServerProject({ install })
						}),
						Effect.catch((error) =>
							Effect.succeed(Message.FailedOpening({ detail: error.message })),
						),
					),
		),
	)
}

const installModpack = (
	{
		projectId,
		versionId,
		title,
		iconUrl,
	}: Pick<typeof AlreadyInstalled.Type, 'projectId' | 'versionId' | 'title' | 'iconUrl'>,
	duplicate: boolean,
) =>
	InstallModpack.make({ projectId, versionId, title, iconUrl, duplicate }).pipe(
		Command.map((outcome) => {
			switch (outcome._tag) {
				case 'Installed':
					return Message.Ignored()
				case 'InstallFailed':
					return Message.FailedOpening({ detail: outcome.reason })
				case 'AlreadyInstalled':
					return Message.ModpackAlreadyInstalled(outcome)
			}
		}),
	)

export const installPack = (path: string, sandbox: boolean) =>
	InstallModpackFile.make({ path, sandbox }).pipe(
		Command.match({
			onSuccess: () => Message.Ignored(),
			onFailure: (detail) => Message.FailedOpening({ detail }),
		}),
	)

const instanceRoute = (instanceId: string): typeof AppRoute.Type => ({
	_tag: 'InstanceContent',
	params: { id: instanceId },
	search: {},
})

const failedPlay = (error: MinecraftAccountRequired | ActionFailed) =>
	error._tag === 'MinecraftAccountRequired'
		? Message.PlayNeedsMinecraftAccount()
		: Message.FailedPlay({ failure: error })

const joinServerProject = (projectId: string) =>
	JoinServerProject.make({ projectId }).pipe(
		Command.match({
			onSuccess: (instanceId) =>
				instanceId === null ? Message.NoInstancePlays({ projectId }) : Message.Ignored(),
			onFailure: failedPlay,
		}),
	)

/**
 * Acts on the links and files the App is asked to open. It sits above the Shell, which starts
 * again when the account changes, so a link in flight then is not lost.
 */
export const OpenedLinksView = Html.component({
	name: 'OpenedLinks',
	model: Schema.Struct({
		/** An opened link held until an account signs in. */
		signInFor: Schema.NullOr(OpenRequest),
		/** The last opened pack the warning asked about, drawn until it has faded out. */
		unknownPack: Schema.NullOr(UnknownPack),
		warning: Schema.Boolean,
		/** The project of an install link, while the user picks an instance for it. */
		picking: Schema.NullOr(OpenedInstall.cases.Project.fields.picking),
		/** The modpack server a play link names and no instance plays, while the user confirms. */
		serverOffer: Schema.NullOr(ServerInstall),
		/** A linked modpack this machine has already, asking whether to make another. */
		duplicating: Schema.NullOr(AlreadyInstalled),
		/** The code of an opened `amberite://approve` link, while its Core is being added. */
		approveCode: Schema.NullOr(Schema.String),
		/** The invite of an opened link to a share, while the user decides on it. */
		inviteId: Schema.NullOr(Schema.String),
		/** An opened link started a game, which needs a Minecraft account first. */
		minecraftRequired: Schema.Boolean,
		launchFailure: Schema.NullOr(ActionFailed),
	}),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({
		signInFor: null,
		unknownPack: null,
		warning: false,
		picking: null,
		serverOffer: null,
		duplicating: null,
		approveCode: null,
		inviteId: null,
		minecraftRequired: false,
		launchFailure: null,
	}),
	update: {
		OpenedRequest: ($, { request }) => $.run(AllowRequest.make({ request })),
		RequestNeedsAccount: ($, { request }) => $.evolve({ signInFor: request }),
		ChangedAccount: ($, { signedIn }) =>
			signedIn && $.model.signInFor !== null
				? $.evolve({ signInFor: null }).run(AllowRequest.make({ request: $.model.signInFor }))
				: $.model,
		// The account change can come first, and then it let the link through already.
		SignedInForRequest: ($) =>
			$.model.signInFor === null
				? $.model
				: $.evolve({ signInFor: null }).run(AllowRequest.make({ request: $.model.signInFor })),
		CanceledSignInForRequest: ($) => $.evolve({ signInFor: null }),
		FoundInstall: ($, { install }) =>
			install._tag === 'Modpack'
				? $.run(installModpack(install, install.duplicate))
				: $.evolve({ picking: install.picking }),
		ClosedInstall: ($) => $.evolve({ picking: null }),
		ModpackAlreadyInstalled: ($, found) => $.evolve({ duplicating: found }),
		ClickedDuplicate: ($) =>
			$.model.duplicating === null ? $.model : $.run(installModpack($.model.duplicating, true)),
		ClosedDuplicate: ($) => $.evolve({ duplicating: null }),
		FoundUnknownPack: ($, { pack }) => $.evolve({ unknownPack: pack, warning: true }),
		InstallPack: ($, { path, sandbox }) => $.run(installPack(path, sandbox)),
		InstalledAnyway: ($, { path, dontShowAgain }) => {
			const installing = $.run(installPack(path, false))
			return dontShowAgain
				? installing.run(StopWarning.make({}).pipe(Command.map(() => Message.Ignored())))
				: installing
		},
		ClosedUnknownPack: ($) => $.evolve({ warning: false }),
		ClosedApprove: ($) => $.evolve({ approveCode: null }),
		AcceptedInvite: ($, { inviteId, preview, sandbox }) =>
			$.run(
				InstallShare.make({ source: { _tag: 'Link', inviteId }, preview, sandbox }).pipe(
					Command.match({
						onSuccess: () => Message.Ignored(),
						onFailure: (failed) => Message.FailedShare({ failed }),
					}),
				),
			),
		ClosedInvite: ($) => $.evolve({ inviteId: null }),
		FailedShare: ($, { failed }) =>
			$.send(Notifications, shareFailedNotification($.reads.intl, failed)),
		NoInstancePlays: ($, { projectId }) => $.run(FindServerProject.make({ projectId })),
		// Only a server with its own modpack asks first, as on its page.
		FoundServerProject: ($, { install }) =>
			install.content.kind === 'modpack'
				? $.evolve({ serverOffer: install })
				: $.send(NewInstance, InstallServer({ server: install })),
		ClosedServerProject: ($) => $.evolve({ serverOffer: null }),
		ConfirmedServerProject: ($) =>
			$.model.serverOffer === null
				? $.model
				: $.send(NewInstance, InstallServer({ server: $.model.serverOffer })),
		JoinedHostedServer: ($, { serverId, instanceId }) =>
			$.run(
				Router.push(
					AppRoute,
					instanceId === null
						? { _tag: 'ServerManagePlay', params: { id: serverId }, search: {} }
						: instanceRoute(instanceId),
				).pipe(Command.asNoop),
			),
		PlayNeedsMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedPlay: ($, { failure }) => $.evolve({ launchFailure: () => failure }),
		ClosedLaunchError: ($) => $.evolve({ launchFailure: null }),
		FailedOpening: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: detail,
						type: 'error',
					},
				}),
			),
		Ignored: ($) => $.model,
		AllowedRequest: ($, { request }) => {
			switch (request._tag) {
				case 'InstallProject':
				case 'InstallVersion': {
					const projectId = request._tag === 'InstallProject' ? request.projectId : null
					const versionId = request._tag === 'InstallVersion' ? request.versionId : null
					return $.run(
						FindOpenedInstall.make({ projectId, versionId }).pipe(
							Command.match({
								onSuccess: (install) => Message.FoundInstall({ install }),
								onFailure: (detail) => Message.FailedOpening({ detail }),
							}),
						),
					)
				}
				case 'InstallModpackFile':
					return $.run(PreviewModpackFile.make({ path: request.path }))
				case 'ApproveCore':
					return $.evolve({ approveCode: request.code })
				case 'AcceptInvite':
					return $.evolve({ inviteId: request.inviteId })
				case 'LaunchInstance': {
					const { instanceId, server, singleplayerWorld } = request
					const quickPlay =
						server !== null
							? ({ _tag: 'Server', address: server } as const)
							: singleplayerWorld !== null
								? ({ _tag: 'World', world: singleplayerWorld } as const)
								: ({ _tag: 'None' } as const)
					return $.run(
						PlayInstance.make({ instanceId, quickPlay }).pipe(
							Command.match({ onSuccess: () => Message.Ignored(), onFailure: failedPlay }),
						),
					)
				}
				case 'PlayServerProject':
					return $.run(
						Router.push(AppRoute, {
							_tag: 'Description',
							params: { id: request.projectId },
							search: {},
						}).pipe(Command.asNoop),
					).run(joinServerProject(request.projectId))
				case 'PlayHostingServer': {
					const { serverId } = request
					return $.run(
						JoinHostedServer.make({ serverId }).pipe(
							Command.match({
								onSuccess: (instanceId) => Message.JoinedHostedServer({ serverId, instanceId }),
								onFailure: failedPlay,
							}),
						),
					)
				}
			}
		},
	},
	subscriptions: () => [
		Subscription.make('account', null, () =>
			Stream.unwrap(
				Effect.map(Session, ({ signedIn }) =>
					Stream.map(SubscriptionRef.changes(signedIn), (signedIn) =>
						Message.ChangedAccount({ signedIn: signedIn !== null }),
					),
				),
			),
		),
		Subscription.make('open-requests', null, () =>
			Stream.map(takeOpenRequests(OPENS), (request) => Message.OpenedRequest({ request })),
		),
	],
	view: (h, model) =>
		h.div.class('contents').children(
			SignInModal(h, {
				props: { open: model.signInFor !== null, required: true },
				onEmit: {
					Hide: () => Message.CanceledSignInForRequest(),
					SignedIn: () => Message.SignedInForRequest(),
				},
			}),
			model.approveCode !== null &&
				AddCore(h, {
					key: `approve-${model.approveCode}`,
					props: { open: true, code: model.approveCode },
					onEmit: { Added: () => undefined, Hide: () => Message.ClosedApprove() },
				}),
			model.inviteId !== null &&
				JoinShare(h, {
					key: `invite-${model.inviteId}`,
					props: { source: { _tag: 'Link', inviteId: model.inviteId } },
					onEmit: {
						Accepted: ({ preview, sandbox }) =>
							model.inviteId === null
								? undefined
								: Message.AcceptedInvite({ inviteId: model.inviteId, preview, sandbox }),
						Closed: () => Message.ClosedInvite(),
						Skipped: () => undefined,
					},
				}),
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			LaunchErrorModal(h, {
				key: 'launch-error',
				props: { failure: model.launchFailure },
				onEmit: { Closed: () => Message.ClosedLaunchError() },
			}),
			UnknownFileWarningModal(h, {
				props: {
					open: model.warning,
					mode: (model.unknownPack?.externalFiles.length ?? 0) > 0 ? 'modpack' : 'mod',
					fileName: model.unknownPack?.fileName ?? '',
					externalFiles: model.unknownPack?.externalFiles ?? [],
					offerSandbox: model.unknownPack?.offerSandbox ?? false,
				},
				onEmit: {
					Continue: ({ dontShowAgain }) =>
						model.unknownPack === null
							? undefined
							: Message.InstalledAnyway({ path: model.unknownPack.path, dontShowAgain }),
					Sandbox: () =>
						model.unknownPack === null
							? undefined
							: Message.InstallPack({ path: model.unknownPack.path, sandbox: true }),
					Hide: () => Message.ClosedUnknownPack(),
				},
			}),
			InstallToInstanceModal(h, {
				key: 'install-project',
				props: { picking: model.picking, showProject: true },
				onEmit: { Closed: () => Message.ClosedInstall() },
			}),
			model.serverOffer !== null &&
				InstallToPlayModal(h, {
					key: 'install-server',
					props: { install: model.serverOffer },
					onEmit: {
						Install: () => Message.ConfirmedServerProject(),
						Closed: () => Message.ClosedServerProject(),
					},
				}),
			ModpackAlreadyInstalledModal(h, {
				key: 'duplicate',
				props: { found: model.duplicating },
				onEmit: {
					Duplicate: () => Message.ClickedDuplicate(),
					Closed: () => Message.ClosedDuplicate(),
				},
			}),
		),
})

export const OpenedLinks = OpenedLinksView.pipe(
	Component.provide(
		Layer.mergeAll(
			AllowRequest.layer,
			PreviewModpackFile.layer,
			FindOpenedInstall.layer,
			InstallModpackFile.layer,
			StopWarning.layer,
			InstallModpack.layer,
			FindServerProject.layer,
			InstallShare.layer,
			PlayInstance.layer,
			JoinServerProject.layer,
			JoinHostedServer.layer,
		),
	),
)
