import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import { OpenRequest } from '@amberite/contracts/host'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { UnknownFileWarningModal } from '@amberite/ui/components/modal/UnknownFileWarningModal'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignInRequiredModal } from '../account/components/SignInRequiredModal.ts'
import { InstallToInstanceModal } from '../browse/InstallToInstanceModal.ts'
import { ModpackAlreadyInstalledModal } from '../content/components/ModpackAlreadyInstalledModal.ts'
import {
	AlreadyInstalled,
	InstallModpack,
	InstallServerProject,
	ServerInstall,
	serverInstallOf,
} from '../content/install.ts'
import {
	type ActionFailed,
	JoinHostedServer,
	JoinServerProject,
	PlayInstance,
} from '../playing/commands.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { AppRoute } from '../routes.ts'
import { AddCore } from '../servers/components/AddCore.ts'
import { takeOpenRequests } from './open-requests.ts'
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
	FoundInstall: { install: OpenedInstall, linkedVersion: Schema.NullOr(Schema.String) },
	ClosedInstall: {},
	ConfirmedModpack: {},
	ModpackAlreadyInstalled: AlreadyInstalled.fields,
	ClickedDuplicate: {},
	ClosedDuplicate: {},
	FoundUnknownPack: { pack: UnknownPack },
	InstallPack: { path: Schema.String, sandbox: Schema.Boolean },
	ClosedUnknownPack: {},
	StartedInstall: {},
	ClosedApprove: {},
	JoinedServerProject: { projectId: Schema.String, instanceId: Schema.NullOr(Schema.String) },
	FoundServerProject: { install: ServerInstall },
	ConfirmedServerProject: {},
	ClosedServerProject: {},
	InstalledServerProject: { projectId: Schema.String },
	JoinedHostedServer: { serverId: Schema.String, instanceId: Schema.NullOr(Schema.String) },
	Played: {},
	PlayNeedsMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedOpening: { title: Schema.String, detail: Schema.String },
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
						const offerSandbox =
							settings.featureFlags['sandbox_install_ctas'] === true &&
							settings.sandbox.mode === 'never' &&
							(yield* desktop.GetSandboxUnavailableReason()) === null
						return Message.FoundUnknownPack({
							pack: { path, fileName, externalFiles: preview.externalFiles, offerSandbox },
						})
					}).pipe(
						Effect.catch((error) =>
							Effect.succeed(
								Message.FailedOpening({
									title: 'Could not read the modpack',
									detail: error.message,
								}),
							),
						),
					),
		),
	)
}

/** Reads what a play link's server project installs, to offer when no instance plays it. */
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
							return install === null
								? Message.FailedOpening({
										title: 'Could not install the server',
										detail: 'This project is not a Java server.',
									})
								: Message.FoundServerProject({ install })
						}),
						Effect.catch((error) =>
							Effect.succeed(
								Message.FailedOpening({
									title: 'Could not install the server',
									detail: error.message,
								}),
							),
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
					return Message.StartedInstall()
				case 'InstallFailed':
					return Message.FailedOpening({
						title: 'Could not install the modpack',
						detail: outcome.reason,
					})
				case 'AlreadyInstalled':
					return Message.ModpackAlreadyInstalled(outcome)
			}
		}),
	)

export const installPack = (path: string, sandbox: boolean) =>
	InstallModpackFile.make({ path, sandbox }).pipe(
		Command.match({
			onSuccess: () => Message.StartedInstall(),
			onFailure: (detail) =>
				Message.FailedOpening({ title: 'Could not install the modpack', detail }),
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
		: Message.FailedOpening({ title: 'Could not start the game', detail: error.reason })

const joinServerProject = (projectId: string) =>
	JoinServerProject.make({ projectId }).pipe(
		Command.match({
			onSuccess: (instanceId) => Message.JoinedServerProject({ projectId, instanceId }),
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
		/** An opened pack the warning asks about. */
		unknownPack: Schema.NullOr(UnknownPack),
		/** What an install link offers, while the user picks an instance or confirms. */
		offer: Schema.NullOr(OpenedInstall),
		/** A server project a play link names and no instance plays, while the user confirms. */
		serverOffer: Schema.NullOr(ServerInstall),
		/** A linked modpack this machine has already, asking whether to make another. */
		duplicating: Schema.NullOr(AlreadyInstalled),
		/** The code of an opened `amberite://approve` link, while its Core is being added. */
		approveCode: Schema.NullOr(Schema.String),
		/** An opened link started a game, which needs a Minecraft account first. */
		minecraftRequired: Schema.Boolean,
	}),
	message: Message,
}).make({
	init: () => ({
		signInFor: null,
		unknownPack: null,
		offer: null,
		serverOffer: null,
		duplicating: null,
		approveCode: null,
		minecraftRequired: false,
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
		// The project's page shows what the link installs, under the offer.
		FoundInstall: ($, { install, linkedVersion }) => {
			const projectId = install._tag === 'Modpack' ? install.projectId : install.picking.projectId
			return $.evolve({ offer: install }).run(
				Router.push(
					AppRoute,
					linkedVersion === null
						? { _tag: 'Description', params: { id: projectId }, search: {} }
						: { _tag: 'Version', params: { id: projectId, version: linkedVersion }, search: {} },
				).pipe(Command.asNoop),
			)
		},
		ClosedInstall: ($) => $.evolve({ offer: null }),
		ConfirmedModpack: ($) =>
			$.model.offer?._tag === 'Modpack' ? $.run(installModpack($.model.offer, false)) : $.model,
		ModpackAlreadyInstalled: ($, found) => $.evolve({ duplicating: found }),
		ClickedDuplicate: ($) =>
			$.model.duplicating === null ? $.model : $.run(installModpack($.model.duplicating, true)),
		ClosedDuplicate: ($) => $.evolve({ duplicating: null }),
		FoundUnknownPack: ($, { pack }) => $.evolve({ unknownPack: pack }),
		InstallPack: ($, { path, sandbox }) => $.run(installPack(path, sandbox)),
		ClosedUnknownPack: ($) => $.evolve({ unknownPack: null }),
		StartedInstall: ($) => $.model,
		ClosedApprove: ($) => $.evolve({ approveCode: null }),
		// With no instance, the project's page shows what the offer installs, under it.
		JoinedServerProject: ($, { projectId, instanceId }) =>
			instanceId === null
				? $.run(
						Router.push(AppRoute, {
							_tag: 'Description',
							params: { id: projectId },
							search: {},
						}).pipe(Command.asNoop),
					).run(FindServerProject.make({ projectId }))
				: $.run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop)),
		FoundServerProject: ($, { install }) => $.evolve({ serverOffer: install }),
		ClosedServerProject: ($) => $.evolve({ serverOffer: null }),
		ConfirmedServerProject: ($) =>
			$.model.serverOffer === null
				? $.model
				: $.evolve({ serverOffer: null }).run(
						InstallServerProject.make($.model.serverOffer).pipe(
							Command.map((outcome) =>
								outcome._tag === 'Installed'
									? Message.InstalledServerProject({ projectId: outcome.projectId })
									: Message.FailedOpening({
											title: 'Could not install the server',
											detail: outcome.reason,
										}),
							),
						),
					),
		// The link asked to play, so the finished install joins the server.
		InstalledServerProject: ($, { projectId }) => $.run(joinServerProject(projectId)),
		JoinedHostedServer: ($, { serverId, instanceId }) =>
			$.run(
				Router.push(
					AppRoute,
					instanceId === null
						? { _tag: 'ServerManagePlay', params: { id: serverId }, search: {} }
						: instanceRoute(instanceId),
				).pipe(Command.asNoop),
			),
		Played: ($) => $.model,
		PlayNeedsMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedOpening: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: { title, text: detail, type: 'error' } }),
			),
		AllowedRequest: ($, { request }) => {
			switch (request._tag) {
				case 'InstallProject':
				case 'InstallVersion': {
					const projectId = request._tag === 'InstallProject' ? request.projectId : null
					const versionId = request._tag === 'InstallVersion' ? request.versionId : null
					return $.run(
						FindOpenedInstall.make({ projectId, versionId }).pipe(
							Command.match({
								onSuccess: (install) => Message.FoundInstall({ install, linkedVersion: versionId }),
								onFailure: (detail) =>
									Message.FailedOpening({ title: 'Could not open this link', detail }),
							}),
						),
					)
				}
				case 'InstallModpackFile':
					return $.run(PreviewModpackFile.make({ path: request.path }))
				case 'ApproveCore':
					return $.evolve({ approveCode: request.code })
				case 'AcceptInvite':
					return $.run(
						Router.push(AppRoute, {
							_tag: 'ShareInvite',
							params: { inviteId: request.inviteId },
							search: {},
						}).pipe(Command.asNoop),
					)
				case 'LaunchInstance': {
					const { instanceId, server, singleplayerWorld } = request
					const quickPlay =
						server !== null
							? ({ _tag: 'Server', address: server } as const)
							: singleplayerWorld !== null
								? ({ _tag: 'World', world: singleplayerWorld } as const)
								: ({ _tag: 'None' } as const)
					return $.run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop)).run(
						PlayInstance.make({ instanceId, quickPlay }).pipe(
							Command.match({ onSuccess: () => Message.Played(), onFailure: failedPlay }),
						),
					)
				}
				case 'PlayServerProject':
					return $.run(joinServerProject(request.projectId))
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
			SignInRequiredModal(h, {
				props: { open: model.signInFor !== null },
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
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			UnknownFileWarningModal(h, {
				props: {
					open: model.unknownPack !== null,
					mode: 'modpack',
					fileName: model.unknownPack?.fileName ?? '',
					externalFiles: model.unknownPack?.externalFiles ?? [],
					offerSandbox: model.unknownPack?.offerSandbox ?? false,
				},
				onEmit: {
					Continue: () =>
						model.unknownPack === null
							? undefined
							: Message.InstallPack({ path: model.unknownPack.path, sandbox: false }),
					Sandbox: () =>
						model.unknownPack === null
							? undefined
							: Message.InstallPack({ path: model.unknownPack.path, sandbox: true }),
					Hide: () => Message.ClosedUnknownPack(),
				},
			}),
			InstallToInstanceModal(h, {
				key: 'install-project',
				props: { picking: model.offer?._tag === 'Project' ? model.offer.picking : null },
				onEmit: { Closed: () => Message.ClosedInstall() },
			}),
			ConfirmModal(h, {
				key: 'install-modpack',
				props: {
					open: model.offer?._tag === 'Modpack',
					title: `Install ${model.offer?._tag === 'Modpack' ? model.offer.title : ''}?`,
					description: 'This makes a new instance from the modpack.',
					proceedIcon: DownloadIcon,
					proceedLabel: 'Install',
					danger: false,
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedModpack(),
					Hide: () => Message.ClosedInstall(),
					AfterHide: () => undefined,
				},
			}),
			ConfirmModal(h, {
				key: 'install-server',
				props: {
					open: model.serverOffer !== null,
					title: `Install ${model.serverOffer?.name ?? ''} to play?`,
					description: 'This makes a new instance for the server, then joins it.',
					proceedIcon: DownloadIcon,
					proceedLabel: 'Install',
					danger: false,
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedServerProject(),
					Hide: () => Message.ClosedServerProject(),
					AfterHide: () => undefined,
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
			InstallModpack.layer,
			FindServerProject.layer,
			InstallServerProject.layer,
			PlayInstance.layer,
			JoinServerProject.layer,
			JoinHostedServer.layer,
		),
	),
)
