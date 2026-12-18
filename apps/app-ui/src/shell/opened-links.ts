import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Session } from '@amberite/client-runtime/session'
import { OpenRequest } from '@amberite/contracts/host'
import { UnknownFileWarningModal } from '@amberite/effect-ui/components/modal/UnknownFileWarningModal'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignInRequiredModal } from '../account/components/SignInRequiredModal.ts'
import { AppRoute } from '../routes.ts'
import { takeOpenRequests } from './open-requests.ts'
import { FindVersionProject, InstallModpackFile } from './opened-installs.ts'

/** An opened `.mrpack` file Modrinth doesn't fully know, waiting for the user to confirm. */
const UnknownPack = Schema.Struct({
	path: Schema.String,
	fileName: Schema.String,
	externalFiles: Schema.Array(Schema.String),
})

const Message = UiSchema.TaggedEnum({
	OpenedRequest: { request: OpenRequest },
	AllowedRequest: { request: OpenRequest },
	RequestNeedsAccount: { request: OpenRequest },
	SignedInForRequest: {},
	CanceledSignInForRequest: {},
	ChangedAccount: { signedIn: Schema.Boolean },
	FoundVersionProject: { projectId: Schema.String, versionId: Schema.String },
	FoundUnknownPack: { pack: UnknownPack },
	InstallPack: { path: Schema.String },
	ClosedUnknownPack: {},
	StartedInstall: {},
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
						const { warnOnUnknownModpacks } = yield* desktop.GetClientSettings()
						const unknown = preview.unknownFile || preview.externalFiles.length > 0
						if (!unknown || !warnOnUnknownModpacks) return Message.InstallPack({ path })
						const fileName = path.split(/[\\/]/).at(-1) ?? path
						return Message.FoundUnknownPack({
							pack: { path, fileName, externalFiles: preview.externalFiles },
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

/** The page an opened link shows, or `undefined` while its flow is not ported. */
const openedRoute = (request: OpenRequest): typeof AppRoute.Type | undefined => {
	switch (request._tag) {
		// PORT: Content starts the install, and Playing joins the server, on these pages.
		case 'InstallProject':
		case 'PlayServerProject':
			return { _tag: 'Description', params: { id: request.projectId }, search: {} }
		// PORT: Playing launches it, into its server or world.
		case 'LaunchInstance':
			return { _tag: 'InstanceContent', params: { id: request.instanceId }, search: {} }
		// PORT: Servers joins the world.
		case 'PlayHostingServer':
			return { _tag: 'ServerManageOverview', params: { id: request.serverId }, search: {} }
		case 'AcceptInvite':
			return { _tag: 'ShareInvite', params: { inviteId: request.inviteId }, search: {} }
		// These are looked up and started before they would route.
		case 'InstallVersion':
		case 'InstallModpackFile':
		// PORT: Servers adds the Core.
		case 'ApproveCore':
			return undefined
	}
}

const installPack = (path: string) =>
	InstallModpackFile.make({ path }).pipe(
		Command.match({
			onSuccess: () => Message.StartedInstall(),
			onFailure: (detail) =>
				Message.FailedOpening({ title: 'Could not install the modpack', detail }),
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
	}),
	message: Message,
}).make({
	init: () => ({ signInFor: null, unknownPack: null }),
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
		// PORT: Content's version page offers the install, as the old App's confirm modal did.
		FoundVersionProject: ($, { projectId, versionId }) =>
			$.run(
				Router.push(AppRoute, {
					_tag: 'Version',
					params: { id: projectId, version: versionId },
					search: {},
				}).pipe(Command.asNoop),
			),
		FoundUnknownPack: ($, { pack }) => $.evolve({ unknownPack: pack }),
		InstallPack: ($, { path }) => $.run(installPack(path)),
		ClosedUnknownPack: ($) => $.evolve({ unknownPack: null }),
		StartedInstall: ($) => $.model,
		FailedOpening: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: { title, text: detail, type: 'error' } }),
			),
		AllowedRequest: ($, { request }) => {
			if (request._tag === 'InstallVersion') {
				const { versionId } = request
				return $.run(
					FindVersionProject.make({ versionId }).pipe(
						Command.match({
							onSuccess: (projectId) => Message.FoundVersionProject({ projectId, versionId }),
							onFailure: (detail) =>
								Message.FailedOpening({ title: 'Could not open this version', detail }),
						}),
					),
				)
			}
			if (request._tag === 'InstallModpackFile')
				return $.run(PreviewModpackFile.make({ path: request.path }))
			const route = openedRoute(request)
			return route === undefined
				? $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: 'Opening this link is not ported yet',
								type: 'info',
								autoCloseMs: 5000,
							},
						}),
					)
				: $.run(Router.push(AppRoute, route).pipe(Command.asNoop))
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
			UnknownFileWarningModal(h, {
				props: {
					open: model.unknownPack !== null,
					mode: 'modpack',
					fileName: model.unknownPack?.fileName ?? '',
					externalFiles: model.unknownPack?.externalFiles ?? [],
				},
				onEmit: {
					Continue: () =>
						model.unknownPack === null
							? undefined
							: Message.InstallPack({ path: model.unknownPack.path }),
					Hide: () => Message.ClosedUnknownPack(),
				},
			}),
		),
})

export const OpenedLinks = OpenedLinksView.pipe(
	Component.provide(
		Layer.mergeAll(
			AllowRequest.layer,
			PreviewModpackFile.layer,
			FindVersionProject.layer,
			InstallModpackFile.layer,
		),
	),
)
