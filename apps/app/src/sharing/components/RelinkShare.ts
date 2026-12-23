import { Engine } from '@amberite/client-runtime/engine'
import { WatchAccounts } from '@amberite/client-runtime/queries/desktop'
import { Instance, SharedInstanceRelinkPreview } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inviteUrl } from '../invite-url.ts'

const messages = defineMessages({
	title: {
		id: 'installation-settings.relink-shared-instance.title',
		defaultMessage: 'Relink shared instance',
	},
	open: {
		id: 'installation-settings.relink-shared-instance.button',
		defaultMessage: 'Relink shared instance',
	},
	sectionDescription: {
		id: 'installation-settings.relink-shared-instance.description',
		defaultMessage:
			'Reconnect this instance to a shared instance it was unlinked from, using an invite link or ID.',
	},
	header: {
		id: 'installation-settings.relink-shared-instance.modal.header',
		defaultMessage: 'Relink shared instance',
	},
	description: {
		id: 'installation-settings.relink-shared-instance.modal.description',
		defaultMessage: 'Reconnect this instance to a shared instance you own.',
	},
	inputLabel: {
		id: 'installation-settings.relink-shared-instance.modal.input-label',
		defaultMessage: 'Invite link or shared instance ID',
	},
	findButton: {
		id: 'installation-settings.relink-shared-instance.modal.find-button',
		defaultMessage: 'Find shared instance',
	},
	versionSummary: {
		id: 'installation-settings.relink-shared-instance.modal.version-summary',
		defaultMessage: '{loader} {gameVersion} · Version {version}',
	},
	blockedHeader: {
		id: 'installation-settings.relink-shared-instance.modal.blocked-header',
		defaultMessage: "This instance can't be relinked",
	},
	notOwner: {
		id: 'installation-settings.relink-shared-instance.modal.not-owner',
		defaultMessage:
			'Only the owner can relink a shared instance. To get its updates as a member, install it again from your library.',
	},
	serverManaged: {
		id: 'installation-settings.relink-shared-instance.modal.server-managed',
		defaultMessage: "This shared instance is managed by a server, so it can't be relinked.",
	},
	alreadyLinked: {
		id: 'installation-settings.relink-shared-instance.modal.already-linked',
		defaultMessage: 'Your instance "{name}" is already linked to this shared instance.',
	},
	mismatchHeader: {
		id: 'installation-settings.relink-shared-instance.modal.mismatch-header',
		defaultMessage: 'Different game or loader version',
	},
	mismatchBody: {
		id: 'installation-settings.relink-shared-instance.modal.mismatch-body',
		defaultMessage:
			'This instance uses {localLoader} {localGameVersion}, but the shared instance uses {loader} {gameVersion}. Your next publish will change the shared instance to match this instance.',
	},
	confirmBody: {
		id: 'installation-settings.relink-shared-instance.modal.confirm-body',
		defaultMessage:
			'This instance becomes the source of the shared instance again. Members get your changes when you publish an update.',
	},
	relinkButton: {
		id: 'installation-settings.relink-shared-instance.modal.relink-button',
		defaultMessage: 'Relink',
	},
})

const keepsItsLink: ReadonlySet<NonNullable<Instance['link']>['_tag']> = new Set([
	'SharedInstance',
	'ImportedModpack',
	'ServerProject',
	'ServerProjectModpack',
	'ModrinthHosting',
])

const canRelink = ({ link, sharedInstance, quarantined, installStage }: Instance) =>
	sharedInstance === null &&
	!(link !== null && keepsItsLink.has(link._tag)) &&
	!quarantined &&
	installStage === 'installed'

/** Finds the share a pasted invite link or id names, and what relinking to it would mean. */
class FindShare extends Command.Service<FindShare>()('sharing/FindShare', {
	args: { instanceId: Schema.String, input: Schema.String },
	success: SharedInstanceRelinkPreview,
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (args) =>
				engine.GetSharedInstanceRelinkPreview(args).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

/** Attaches the instance to a share its user owns, keeping its files. */
class Relink extends Command.Service<Relink>()('sharing/Relink', {
	args: { instanceId: Schema.String, sharedInstanceId: Schema.String },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (args) =>
				engine.RelinkSharedInstance(args).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	Opened: {},
	Hid: {},
	Typed: { input: Schema.String },
	ClickedFind: {},
	Found: { opening: Schema.Number, preview: SharedInstanceRelinkPreview },
	ClickedBack: {},
	ClickedRelink: {},
	Relinked: {},
	/** `opening` null always tells the user. */
	Failed: { opening: Schema.NullOr(Schema.Number), reason: Schema.String },
})

/**
 * The Installation tab's way back for an unlinked instance: a section that opens a dialog, which
 * looks a share up and attaches the instance to it. It draws nothing for an instance that cannot.
 */
export const RelinkShare = Html.component({
	name: 'RelinkShare',
	props: Schema.Struct({ instance: Instance }),
	model: Schema.Struct({
		open: Schema.Boolean,
		/** Counts the openings, so a lookup from an earlier one is ignored. */
		opening: Schema.Number,
		input: Schema.String,
		preview: Schema.NullOr(SharedInstanceRelinkPreview),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: { accounts: { query: WatchAccounts, args: () => ({}) } },
})
	.make({
		init: () => ({ open: false, opening: 0, input: '', preview: null }),
		update: {
			Opened: ($) => $.set({ open: true, opening: $.model.opening + 1, input: '', preview: null }),
			Hid: ($) => $.evolve({ open: false, opening: $.model.opening + 1 }),
			Typed: ($, { input }) => $.evolve({ input }),
			ClickedFind: ($) => {
				const { opening } = $.model
				const input = $.model.input.trim()
				return input === ''
					? $.model
					: $.run(
							FindShare.make({ instanceId: $.props.instance.id, input }).pipe(
								Command.match({
									onSuccess: (preview) => Message.Found({ opening, preview }),
									onFailure: (reason) => Message.Failed({ opening, reason }),
								}),
							),
						)
			},
			Found: ($, { opening, preview }) =>
				opening === $.model.opening ? $.evolve({ preview }) : $.model,
			ClickedBack: ($) => $.evolve({ preview: null }),
			ClickedRelink: ($) => {
				const { preview } = $.model
				return preview === null || preview.blocker !== null
					? $.model
					: $.run(
							Relink.make({
								instanceId: $.props.instance.id,
								sharedInstanceId: preview.sharedInstanceId,
							}).pipe(
								Command.match({
									onSuccess: () => Message.Relinked(),
									onFailure: (reason) => Message.Failed({ opening: null, reason }),
								}),
							),
						)
			},
			Relinked: ($) => $.evolve({ open: false }),
			Failed: ($, { opening, reason }) =>
				opening !== null && opening !== $.model.opening
					? $.model
					: $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
									text: reason,
									type: 'error',
								},
							}),
						),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { instance } = h.props
			const { preview } = model
			const signedIn =
				AsyncResult.isSuccess(h.queries.accounts) && h.queries.accounts.value.signedIn !== null
			const finding = h.isRunning(FindShare)
			const relinking = h.isRunning(Relink)
			const blocker = preview?.blocker ?? null

			const lookUp = () => [
				h.span.class('text-primary').children(t(messages.description)),
				h.label
					.attr('for', 'relink-shared-instance-input')
					.class('m-0 font-semibold text-contrast')
					.children(t(messages.inputLabel)),
				Input(h, {
					key: 'relink-input',
					id: 'relink-shared-instance-input',
					value: model.input,
					autocomplete: 'off',
					placeholder: inviteUrl('...'),
					disabled: finding,
					wrapperClass: 'w-full',
					onInput: (value) => Message.Typed({ input: String(value ?? '') }),
					input: (input) =>
						input.on('keydown', (event) =>
							event.key === 'Enter' && !finding ? Message.ClickedFind() : undefined,
						),
				}),
			]
			const confirm = (preview: SharedInstanceRelinkPreview) => [
				h.div.class('flex flex-col gap-1 rounded-2xl bg-button-bg p-4').children(
					h.span.class('text-lg font-semibold text-contrast').children(preview.name),
					h.span.class('text-secondary').children(
						t(messages.versionSummary, {
							loader: formatLoaderLabel(preview.loader),
							gameVersion: preview.gameVersion,
							version: preview.version,
						}),
					),
				),
				blocker !== null &&
					Admonition(h, {
						type: 'critical',
						header: t(messages.blockedHeader),
						body:
							blocker.type === 'already_linked'
								? t(messages.alreadyLinked, { name: blocker.instanceName })
								: t(blocker.type === 'not_owner' ? messages.notOwner : messages.serverManaged),
					}),
				blocker === null &&
					(preview.gameVersionMismatch || preview.loaderMismatch) &&
					Admonition(h, {
						type: 'warning',
						header: t(messages.mismatchHeader),
						body: t(messages.mismatchBody, {
							localLoader: formatLoaderLabel(instance.loader),
							localGameVersion: instance.gameVersion,
							loader: formatLoaderLabel(preview.loader),
							gameVersion: preview.gameVersion,
						}),
					}),
				blocker === null && h.span.class('text-primary').children(t(messages.confirmBody)),
			]

			return h.div.class('contents').children(
				canRelink(instance) &&
					h.div
						.class('flex flex-col gap-2.5')
						.children(
							h.h2.class('m-0 text-lg font-semibold text-contrast').children(t(messages.title)),
							h.div.children(
								Button(h, { disabled: !signedIn })
									.on('click', Message.Opened())
									.children(LinkIcon(h).attr('aria-hidden', 'true'), t(messages.open)),
							),
							h.span.class('text-primary').children(t(messages.sectionDescription)),
						),
				NewModal(h, {
					props: {
						open: model.open,
						header: t(messages.header),
						maxWidth: '500px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
					slots: {
						body: h.div
							.class('flex flex-col gap-4 pb-1')
							.children(...(preview === null ? lookUp() : confirm(preview))),
						actions: h.div.class('flex justify-end gap-2').children(
							preview === null
								? [
										Button(h, { type: 'outlined' })
											.on('click', Message.Hid())
											.children(XIcon(h), t(commonMessages.cancelButton)),
										Button(h, {
											type: 'colored',
											color: 'brand',
											disabled: model.input.trim() === '' || finding,
										})
											.on('click', Message.ClickedFind())
											.children(SearchIcon(h), t(messages.findButton)),
									]
								: [
										Button(h, { type: 'outlined', disabled: relinking })
											.on('click', Message.ClickedBack())
											.children(LeftArrowIcon(h), t(commonMessages.backButton)),
										Button(h, {
											type: 'colored',
											color: 'brand',
											disabled: blocker !== null || relinking,
										})
											.on('click', Message.ClickedRelink())
											.children(LinkIcon(h), t(messages.relinkButton)),
									],
						),
					},
				}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(WatchAccounts.layer, FindShare.layer, Relink.layer)))
