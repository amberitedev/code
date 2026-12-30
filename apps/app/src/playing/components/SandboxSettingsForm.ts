import { Desktop } from '@amberite/client-runtime/desktop'
import { SandboxSettings } from '@amberite/contracts/settings'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { SANDBOX_HELP_URL } from '@amberite/ui/utils/support-links'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ShieldIcon from '@modrinth/assets/icons/shield.svg?view'
import ShieldOffIcon from '@modrinth/assets/icons/shield-off.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PickFolder } from '../commands.ts'

const messages = defineMessages({
	info: {
		id: 'app.settings.sandbox.info',
		defaultMessage:
			'The sandbox isolates Minecraft, limiting mods to your system files, .minecraft, and anything we allow or you allow below. Some mods may not work if the sandbox blocks access they need. <link>Learn more</link>',
	},
	title: { id: 'app.settings.sandbox.title', defaultMessage: 'Sandbox instances' },
	instanceTitle: { id: 'app.settings.sandbox.instance.title', defaultMessage: 'Sandbox instance' },
	description: {
		id: 'app.settings.sandbox.description',
		defaultMessage: 'Launch instances in a sandbox to restrict what mods can access.',
	},
	instanceDescription: {
		id: 'app.settings.sandbox.instance.description',
		defaultMessage: 'Launch this instance in a sandbox to restrict what mods can access.',
	},
	unavailable: {
		id: 'app.settings.sandbox.unavailable',
		defaultMessage:
			'Sandboxing is unavailable on this system, so instances that need the sandbox will not launch: {reason}',
	},
	settingsTitle: { id: 'app.settings.sandbox.settings-title', defaultMessage: 'Sandbox settings' },
	network: { id: 'app.settings.sandbox.network', defaultMessage: 'Access network' },
	networkDescription: {
		id: 'app.settings.sandbox.network.description',
		defaultMessage: 'Allows connections to the internet, multiplayer servers, and online services.',
	},
	thisComputer: {
		id: 'app.settings.sandbox.this-computer',
		defaultMessage: 'Connect to other programs on this PC',
	},
	thisComputerDescription: {
		id: 'app.settings.sandbox.this-computer.description',
		defaultMessage:
			'Some mods talk to programs such as OBS. Windows asks an administrator once, for all your instances.',
	},
	thisComputerRefused: {
		id: 'app.settings.sandbox.this-computer.refused',
		defaultMessage: 'Windows did not allow it. Everything else still works, and you can try again.',
	},
	allow: { id: 'app.settings.sandbox.this-computer.allow', defaultMessage: 'Allow' },
	downloads: {
		id: 'app.settings.sandbox.downloads',
		defaultMessage: 'Read-only access to downloads folder',
	},
	downloadsDescription: {
		id: 'app.settings.sandbox.downloads.description',
		defaultMessage: 'Allows mods to read files in your Downloads folder.',
	},
	documents: {
		id: 'app.settings.sandbox.documents',
		defaultMessage: 'Read-only access to documents folder',
	},
	documentsDescription: {
		id: 'app.settings.sandbox.documents.description',
		defaultMessage: 'Allows mods to read files in your Documents folder.',
	},
	folders: { id: 'app.settings.sandbox.folders', defaultMessage: 'Access other folders' },
	foldersDescription: {
		id: 'app.settings.sandbox.folders.description',
		defaultMessage:
			'Allows mods to read or modify files you choose. Only add folders you’re comfortable giving them access to.',
	},
	folderPlaceholder: {
		id: 'app.settings.sandbox.folders.placeholder',
		defaultMessage: 'Path to folder...',
	},
	browse: { id: 'app.settings.sandbox.folders.browse', defaultMessage: 'Browse for a folder' },
	add: { id: 'app.settings.sandbox.folders.add', defaultMessage: 'Add' },
	disableHeader: {
		id: 'app.settings.sandbox.disable.header',
		defaultMessage: 'Disable the sandbox?',
	},
	disableDescription: {
		id: 'app.settings.sandbox.disable.description',
		defaultMessage:
			'If someone online or a mod asks you to disable the sandbox, they may be trying to gain access to your personal data. Before disabling it, confirm that you understand the risks below.',
	},
	risksTitle: {
		id: 'app.settings.sandbox.disable.risks-title',
		defaultMessage: 'A malicious mod could:',
	},
	filesTitle: {
		id: 'app.settings.sandbox.disable.risk.files.title',
		defaultMessage: 'Read, change, or delete your files',
	},
	filesDescription: {
		id: 'app.settings.sandbox.disable.risk.files.description',
		defaultMessage: 'Your documents, photos, and other files could be stolen or erased.',
	},
	passwordsTitle: {
		id: 'app.settings.sandbox.disable.risk.passwords.title',
		defaultMessage: 'Steal your passwords and logins',
	},
	passwordsDescription: {
		id: 'app.settings.sandbox.disable.risk.passwords.description',
		defaultMessage: 'Your Discord, browser passwords, and banking credentials could be stolen.',
	},
	accountTitle: {
		id: 'app.settings.sandbox.disable.risk.account.title',
		defaultMessage: 'Take over your Minecraft account',
	},
	accountDescription: {
		id: 'app.settings.sandbox.disable.risk.account.description',
		defaultMessage: 'Someone could gain access to your account, impersonate you, or lock you out.',
	},
	help: {
		id: 'app.settings.sandbox.disable.help',
		defaultMessage:
			'If you have any questions, <support>contact support</support> or read our <article>help article</article> before continuing.',
	},
	confirmDisable: { id: 'app.settings.sandbox.disable.confirm', defaultMessage: 'Disable sandbox' },
})

const SUPPORT_URL = 'https://support.modrinth.com'

const permissions = [
	{ key: 'allowNetwork', label: messages.network, description: messages.networkDescription },
	{ key: 'allowDownloads', label: messages.downloads, description: messages.downloadsDescription },
	{ key: 'allowDocuments', label: messages.documents, description: messages.documentsDescription },
] as const

const risks = [
	{ title: messages.filesTitle, description: messages.filesDescription },
	{ title: messages.passwordsTitle, description: messages.passwordsDescription },
	{ title: messages.accountTitle, description: messages.accountDescription },
] as const

const Permission = Schema.Literals(['allowNetwork', 'allowDownloads', 'allowDocuments'])

/** Why this machine can't sandbox a game, or `null` when it can. */
class SandboxUnavailableReason extends Query.Service<SandboxUnavailableReason>()(
	'playing/SandboxUnavailableReason',
	{ success: Schema.NullOr(Schema.String), staleTime: 'Infinity' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.GetSandboxUnavailableReason().pipe(Effect.orElseSucceed(() => null)),
		),
	)
}

/** Whether an administrator still has to let sandboxed games reach other programs on this PC. */
class ThisComputerNeedsAllowing extends Query.Service<ThisComputerNeedsAllowing>()(
	'playing/ThisComputerNeedsAllowing',
	{ success: Schema.Boolean, staleTime: '0 millis' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.GetThisComputerNeedsAllowing().pipe(Effect.orElseSucceed(() => false)),
		),
	)
}

/** Asks an administrator for it, and answers whether they said yes. */
export class AllowThisComputer extends Command.Service<AllowThisComputer>()(
	'playing/AllowThisComputer',
	{ success: Schema.Boolean, invalidates: () => [ThisComputerNeedsAllowing.entry({})] },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.AllowThisComputer().pipe(
					Effect.as(true),
					Effect.tapError((error) => Effect.logWarning('Could not allow this computer', error)),
					Effect.orElseSucceed(() => false),
				),
		),
	)
}

/** Copies a sandbox folder's path. */
class CopyFolder extends Command.Service<CopyFolder>()('playing/CopyFolder', {
	args: { folder: Schema.String },
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ folder }) =>
			Effect.tryPromise({
				try: () => navigator.clipboard.writeText(folder),
				catch: (cause) => String(cause),
			}).pipe(
				Effect.tapError((reason) => Effect.logWarning('Could not copy the folder', reason)),
				Effect.ignore,
			),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ToggledSandbox: { on: Schema.Boolean },
	ToggledPermission: { key: Permission, value: Schema.Boolean },
	ClickedAllowThisComputer: {},
	AskedForThisComputer: { allowed: Schema.Boolean },
	TypedFolder: { folder: Schema.String },
	ClickedBrowse: {},
	PickedFolder: { folder: Schema.NullOr(Schema.String) },
	SubmittedFolder: {},
	ClickedFolder: { folder: Schema.String },
	CopiedFolder: { folder: Schema.String },
	ForgotCopied: { folder: Schema.String },
	ClickedRemove: { index: Schema.Number },
	ToggledRisk: { index: Schema.Number, value: Schema.Boolean },
	ClickedDisable: {},
	ClosedDisable: {},
})

export const SandboxSettingsFormEvents = UiSchema.TaggedEnum({
	Changed: { settings: SandboxSettings },
})

const forgetCopied = Command.make(
	'playing/ForgetCopiedFolder',
	{ args: { folder: Schema.String } },
	({ folder }) => Effect.sleep('1500 millis').pipe(Effect.as(Message.ForgotCopied({ folder }))),
)

const NO_RISKS = risks.map(() => false)

/**
 * The sandbox's settings, for the App's defaults or one instance's. Turning the sandbox off asks
 * the user to acknowledge each risk first. Every change emits the whole new settings.
 */
export const SandboxSettingsFormNoDeps = Html.component({
	name: 'SandboxSettingsForm',
	props: Schema.Struct({
		settings: SandboxSettings,
		/** Words it for one instance instead of every instance. */
		instance: Schema.optional(Schema.Boolean),
		/** The settings are the App's to change: they show faded and take no input. */
		disabled: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		/** The folder being typed. */
		folder: Schema.String,
		/** The folder just copied, while its check shows. */
		copied: Schema.NullOr(Schema.String),
		/** An administrator's answer about this PC: none yet, being asked, or a no. */
		thisComputer: Schema.Literals(['idle', 'asking', 'refused']),
		disabling: Schema.Boolean,
		acknowledged: Schema.Array(Schema.Boolean),
	}),
	message: Message,
	events: SandboxSettingsFormEvents,
	reads: { intl: I18n },
	queries: {
		unavailable: { query: SandboxUnavailableReason, args: () => ({}) },
		needsAllowing: { query: ThisComputerNeedsAllowing, args: () => ({}) },
	},
}).make({
	init: () => ({
		folder: '',
		copied: null,
		thisComputer: 'idle',
		disabling: false,
		acknowledged: NO_RISKS,
	}),
	update: {
		ToggledSandbox: ($, { on }) =>
			on
				? $.emit(
						SandboxSettingsFormEvents.Changed({
							settings: { ...$.props.settings, mode: 'always' },
						}),
					)
				: $.evolve({ disabling: true, acknowledged: NO_RISKS }),
		ToggledPermission: ($, { key, value }) =>
			$.emit(
				SandboxSettingsFormEvents.Changed({ settings: { ...$.props.settings, [key]: value } }),
			),
		ClickedAllowThisComputer: ($) =>
			$.evolve({ thisComputer: 'asking' }).run(
				AllowThisComputer.make().pipe(
					Command.map((allowed) => Message.AskedForThisComputer({ allowed })),
				),
			),
		AskedForThisComputer: ($, { allowed }) =>
			$.evolve({ thisComputer: allowed ? 'idle' : 'refused' }),
		TypedFolder: ($, { folder }) => $.evolve({ folder }),
		ClickedBrowse: ($) =>
			$.run(PickFolder.make().pipe(Command.map((folder) => Message.PickedFolder({ folder })))),
		PickedFolder: ($, { folder }) => (folder === null ? $.model : $.evolve({ folder })),
		SubmittedFolder: ($) => {
			const folder = $.model.folder.trim()
			const { settings } = $.props
			return folder === '' || settings.extraPaths.includes(folder)
				? $.model
				: $.evolve({ folder: '' }).emit(
						SandboxSettingsFormEvents.Changed({
							settings: { ...settings, extraPaths: [...settings.extraPaths, folder] },
						}),
					)
		},
		ClickedFolder: ($, { folder }) =>
			$.run(CopyFolder.make({ folder }).pipe(Command.map(() => Message.CopiedFolder({ folder })))),
		CopiedFolder: ($, { folder }) =>
			$.evolve({ copied: folder }).run(forgetCopied.make({ folder })),
		ForgotCopied: ($, { folder }) =>
			$.model.copied === folder ? $.evolve({ copied: null }) : $.model,
		ClickedRemove: ($, { index }) => {
			const { settings } = $.props
			return $.emit(
				SandboxSettingsFormEvents.Changed({
					settings: { ...settings, extraPaths: settings.extraPaths.filter((_, i) => i !== index) },
				}),
			)
		},
		ToggledRisk: ($, { index, value }) =>
			$.evolve({
				acknowledged: (acknowledged) => acknowledged.map((each, i) => (i === index ? value : each)),
			}),
		ClickedDisable: ($) =>
			$.model.acknowledged.every(Boolean)
				? $.evolve({ disabling: false }).emit(
						SandboxSettingsFormEvents.Changed({ settings: { ...$.props.settings, mode: 'never' } }),
					)
				: $.model,
		ClosedDisable: ($) => $.evolve({ disabling: false }),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { settings, instance = false, disabled = false } = h.props
		const sandboxed = settings.mode !== 'never'
		const unavailableReason = AsyncResult.isSuccess(h.queries.unavailable)
			? h.queries.unavailable.value
			: null
		// Windows gives it to every instance at once, so it is only in the App's own settings.
		const needsAllowing =
			!instance &&
			settings.allowNetwork &&
			AsyncResult.isSuccess(h.queries.needsAllowing) &&
			h.queries.needsAllowing.value
		const folder = model.folder.trim()
		const canAddFolder = folder !== '' && !settings.extraPaths.includes(folder)
		const row = (
			id: string,
			title: string,
			description: string,
			value: boolean,
			onInput: (value: boolean) => typeof Message.Type,
		) =>
			h.div
				.class('flex items-center justify-between gap-4')
				.children(
					h.div
						.class('flex min-w-0 flex-col gap-1')
						.children(
							h.label.attr('for', id).class('text-lg font-semibold text-contrast').children(title),
							h.p.attr('id', `${id}-description`).class('m-0').children(description),
						),
					h.span
						.class('shrink-0')
						.children(Toggle(h, { id, key: id, value, label: title, onInput })),
				)
		return h.div.class('flex flex-col gap-6').children(
			h.div.class('flex flex-col gap-4').children(
				Admonition(h, {
					type: 'info',
					children: [
						h.p.class('m-0 leading-6').children(
							IntlFormatted(h, {
								intl,
								messageId: messages.info,
								tags: {
									link: (chunks) =>
										h.a
											.attrs({
												href: SANDBOX_HELP_URL,
												target: '_blank',
												rel: 'noopener noreferrer',
											})
											.class(
												'inline-flex items-center gap-1.5 align-bottom font-medium leading-6 text-link hover:underline',
											)
											.children(
												...chunks,
												ExternalIcon(h).class('size-4').attr('aria-hidden', 'true'),
											),
								},
							}),
						),
					],
				}).class('shadow-none transition-opacity', disabled && 'opacity-60'),
				unavailableReason !== null &&
					sandboxed &&
					Admonition(h, {
						type: 'critical',
						body: intl.formatMessage(messages.unavailable, { reason: unavailableReason }),
					}).class('shadow-none'),
				row(
					'sandbox-mode',
					intl.formatMessage(instance ? messages.instanceTitle : messages.title),
					intl.formatMessage(instance ? messages.instanceDescription : messages.description),
					sandboxed,
					(on) => Message.ToggledSandbox({ on }),
				)
					.class('transition-opacity', disabled && 'opacity-60')
					.attr('inert', disabled ? '' : undefined),
			),
			h.div.class('border-0 border-t border-solid border-surface-5 pt-6').children(
				h.div
					.class('transition-opacity', (disabled || !sandboxed) && 'opacity-60')
					.attr('inert', disabled || !sandboxed ? '' : undefined)
					.children(
						h.h2
							.class('m-0 text-xl font-semibold text-contrast')
							.children(intl.formatMessage(messages.settingsTitle)),
						h.div.class('mt-4 flex flex-col gap-6').children(
							...permissions.map((permission) =>
								row(
									`sandbox-${permission.key}`,
									intl.formatMessage(permission.label),
									intl.formatMessage(permission.description),
									settings[permission.key],
									(value) => Message.ToggledPermission({ key: permission.key, value }),
								),
							),
							needsAllowing &&
								h.div
									.key('this-computer')
									.class('flex items-center justify-between gap-4')
									.children(
										h.div.class('flex min-w-0 flex-col gap-1').children(
											h.h3
												.class('m-0 text-lg font-semibold text-contrast')
												.children(intl.formatMessage(messages.thisComputer)),
											h.p
												.class('m-0')
												.attr('aria-live', 'polite')
												.children(
													intl.formatMessage(
														model.thisComputer === 'refused'
															? messages.thisComputerRefused
															: messages.thisComputerDescription,
													),
												),
										),
										Button(h, { disabled: model.thisComputer === 'asking' })
											.class('shrink-0')
											.on('click', Message.ClickedAllowThisComputer())
											.children(ShieldIcon(h), ` ${intl.formatMessage(messages.allow)}`),
									),
							h.div.class('flex flex-col gap-2.5').children(
								h.div
									.class('flex min-w-0 flex-col gap-1')
									.children(
										h.h3
											.class('m-0 text-lg font-semibold text-contrast')
											.children(intl.formatMessage(messages.folders)),
										h.p.class('m-0').children(intl.formatMessage(messages.foldersDescription)),
									),
								h.form
									.class('flex gap-2')
									.on('submit', Message.SubmittedFolder(), { preventDefault: true })
									.children(
										Input(h, {
											key: 'sandbox-folder',
											value: model.folder,
											size: 'medium',
											placeholder: intl.formatMessage(messages.folderPlaceholder),
											inputAttrs: { 'aria-label': intl.formatMessage(messages.folderPlaceholder) },
											wrapperClass: 'min-w-0 flex-1',
											onInput: (value) => Message.TypedFolder({ folder: String(value ?? '') }),
										}),
										IconButton(h, { label: intl.formatMessage(messages.browse), size: 'lg' })
											.on('click', Message.ClickedBrowse())
											.children(FolderSearchIcon(h)),
										Button(h, {
											nativeType: 'submit',
											type: 'colored',
											color: 'brand',
											size: 'lg',
											disabled: !canAddFolder,
										}).children(PlusIcon(h), ` ${intl.formatMessage(messages.add)}`),
									),
								...settings.extraPaths.map((path, index) =>
									h.div
										.key(`folder:${path}`)
										.class('flex items-center gap-2')
										.children(
											Button(h, { size: 'lg' })
												.class('min-w-0 flex-1 !justify-between text-left')
												.on('click', Message.ClickedFolder({ folder: path }))
												.children(
													h.span
														.class('min-w-0 truncate text-base font-semibold text-primary')
														.children(path),
													model.copied === path
														? CheckIcon(h).class('size-5 shrink-0').attr('aria-hidden', 'true')
														: ClipboardCopyIcon(h)
																.class('size-5 shrink-0 text-secondary')
																.attr('aria-hidden', 'true'),
												),
											IconButton(h, {
												label: intl.formatMessage(commonMessages.removeButton),
												type: 'quiet',
												color: 'red',
												interaction: 'filled',
												size: 'lg',
											})
												.class('!text-primary')
												.on('click', Message.ClickedRemove({ index }))
												.children(TrashIcon(h)),
										),
								),
							),
						),
					),
			),
			NewModal(h, {
				key: 'disable-sandbox',
				props: {
					open: model.disabling,
					header: intl.formatMessage(messages.disableHeader),
					fade: 'danger',
					maxWidth: '544px',
				},
				onEmit: { Hide: () => Message.ClosedDisable(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						h.p.class('m-0 leading-6').children(intl.formatMessage(messages.disableDescription)),
						h.div.class('flex flex-col gap-2.5').children(
							h.span
								.class('font-semibold leading-6 text-contrast')
								.children(intl.formatMessage(messages.risksTitle)),
							...risks.map((risk, index) =>
								Checkbox(h, {
									key: `risk-${index}`,
									value: model.acknowledged[index] ?? false,
									description: intl.formatMessage(risk.title),
									color: 'white',
									class:
										'w-full !items-start rounded-xl border !border-solid border-surface-5 !bg-surface-4 !p-3',
									onInput: (value) => Message.ToggledRisk({ index, value }),
									children: [
										h.span
											.class('flex min-w-0 flex-1 flex-col gap-1')
											.children(
												h.span
													.class('font-semibold leading-6 text-contrast')
													.children(intl.formatMessage(risk.title)),
												h.span
													.class('text-sm leading-5 text-primary')
													.children(intl.formatMessage(risk.description)),
											),
									],
								}),
							),
						),
						h.p.class('m-0 leading-6').children(
							IntlFormatted(h, {
								intl,
								messageId: messages.help,
								tags: {
									support: (chunks) =>
										h.a
											.attrs({ href: SUPPORT_URL, target: '_blank', rel: 'noopener noreferrer' })
											.class('font-medium text-link hover:underline')
											.children(...chunks),
									article: (chunks) =>
										h.a
											.attrs({
												href: SANDBOX_HELP_URL,
												target: '_blank',
												rel: 'noopener noreferrer',
											})
											.class('font-medium text-link hover:underline')
											.children(...chunks),
								},
							}),
						),
					),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h)
							.on('click', Message.ClosedDisable())
							.children(
								XIcon(h).attr('aria-hidden', 'true'),
								` ${intl.formatMessage(commonMessages.cancelButton)}`,
							),
						Button(h, {
							type: 'colored',
							color: 'red',
							disabled: !model.acknowledged.every(Boolean),
						})
							.on('click', Message.ClickedDisable())
							.children(
								ShieldOffIcon(h).attr('aria-hidden', 'true'),
								` ${intl.formatMessage(messages.confirmDisable)}`,
							),
					),
				},
			}),
		)
	},
})

export const SandboxSettingsForm = SandboxSettingsFormNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			SandboxUnavailableReason.layer,
			ThisComputerNeedsAllowing.layer,
			AllowThisComputer.layer,
			CopyFolder.layer,
			PickFolder.layer,
		),
	),
)
