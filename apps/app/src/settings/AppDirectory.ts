import { Desktop } from '@amberite/client-runtime/desktop'
import {
	GetAppInfo,
	WatchAppDirectory,
	WatchClientSettings,
} from '@amberite/client-runtime/queries/desktop'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { RestartApp } from '../shell/app-update.ts'

export const appDirectoryMessages = defineMessages({
	title: {
		id: 'app.settings.resource-management.app-directory.title',
		defaultMessage: 'App directory',
	},
	description: {
		id: 'app.settings.resource-management.app-directory.description',
		defaultMessage: 'Where Amberite stores instances and other files.',
	},
	pending: {
		id: 'app.settings.resource-management.app-directory.pending',
		defaultMessage: 'Your app directory will move to {path} the next time Amberite opens.',
	},
	cancelMove: {
		id: 'app.settings.resource-management.app-directory.cancel-move',
		defaultMessage: 'Cancel move',
	},
	moveNow: {
		id: 'app.settings.resource-management.app-directory.move-now',
		defaultMessage: 'Move and restart now',
	},
	openInFinder: {
		id: 'app.settings.resource-management.app-directory.open-in-finder',
		defaultMessage: 'Open in Finder',
	},
	openInExplorer: {
		id: 'app.settings.resource-management.app-directory.open-in-explorer',
		defaultMessage: 'Open in File Explorer',
	},
	openFolder: {
		id: 'app.settings.resource-management.app-directory.open-folder',
		defaultMessage: 'Open folder',
	},
	change: {
		id: 'app.settings.resource-management.app-directory.change',
		defaultMessage: 'Change directory',
	},
	changeToDefault: {
		id: 'app.settings.resource-management.app-directory.change-to-default',
		defaultMessage: 'Change to default',
	},
	moreChangeOptions: {
		id: 'app.settings.resource-management.app-directory.more-change-options',
		defaultMessage: 'More directory options',
	},
	pathCopied: {
		id: 'app.settings.resource-management.app-directory.path-copied-title',
		defaultMessage: 'Path copied',
	},
	pathCopiedText: {
		id: 'app.settings.resource-management.app-directory.path-copied-text',
		defaultMessage: 'The app directory path has been copied to your clipboard.',
	},
	pathCopyFailed: {
		id: 'app.settings.resource-management.app-directory.path-copy-failed-title',
		defaultMessage: 'Failed to copy path',
	},
	header: {
		id: 'app.settings.resource-management.app-directory.modal.header',
		defaultMessage: 'Change app directory',
	},
	warningHeader: {
		id: 'app.settings.resource-management.app-directory.modal.admonition-header',
		defaultMessage: 'All your files will be moved',
	},
	warningBody: {
		id: 'app.settings.resource-management.app-directory.modal.admonition-body',
		defaultMessage:
			"You won't be able to use Amberite while we move your data. This may take a while.",
	},
	currentLabel: {
		id: 'app.settings.resource-management.app-directory.modal.current',
		defaultMessage: 'Current',
	},
	newLabel: {
		id: 'app.settings.resource-management.app-directory.modal.new',
		defaultMessage: 'New',
	},
	choose: {
		id: 'app.settings.resource-management.app-directory.modal.choose',
		defaultMessage: 'Choose a folder',
	},
	pickerTitle: {
		id: 'app.settings.resource-management.app-directory.modal.picker-title',
		defaultMessage: 'Select a new app directory',
	},
	instancesRunning: {
		id: 'app.settings.resource-management.app-directory.modal.instances-running',
		defaultMessage: 'Close all running instances before changing the app directory.',
	},
	nested: {
		id: 'app.settings.resource-management.app-directory.modal.nested',
		defaultMessage: "The new folder can't be inside your current app directory, or contain it.",
	},
	driveRoot: {
		id: 'app.settings.resource-management.app-directory.modal.drive-root',
		defaultMessage:
			"Choose a folder rather than the top of a drive, so your files don't mix with everything else on it.",
	},
	moveAndRestart: {
		id: 'app.settings.resource-management.app-directory.modal.move-and-restart',
		defaultMessage: 'Move and restart',
	},
	moveLater: {
		id: 'app.settings.resource-management.app-directory.modal.move-later',
		defaultMessage: 'Move on next launch',
	},
	moreMoveOptions: {
		id: 'app.settings.resource-management.app-directory.modal.more-options',
		defaultMessage: 'More move options',
	},
})

/** Where the data goes: a folder the user picked, or the folder the App starts with. */
const Target = Schema.TaggedUnion({
	Folder: { path: Schema.String },
	Default: {},
})

const Message = UiSchema.TaggedEnum({
	ClickedCopy: { path: Schema.String },
	Copied: {},
	CopyFailed: { reason: Schema.String },
	ClickedOpenFolder: {},
	ToggledChangeOptions: { open: Schema.Boolean },
	ClickedChange: {},
	ClickedDefault: {},
	Hid: {},
	ClickedBrowse: {},
	Picked: { path: Schema.NullOr(Schema.String) },
	ToggledMoveOptions: { open: Schema.Boolean },
	ClickedMove: { restart: Schema.Boolean },
	Saved: { restart: Schema.Boolean },
	ClickedCancelMove: {},
	ClickedRestart: {},
	Failed: { reason: Schema.String },
	Done: {},
})

class CopyPath extends Command.Service<CopyPath>()('settings/CopyPath', {
	args: { path: Schema.String },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ path }) =>
			Effect.tryPromise({
				try: () => navigator.clipboard.writeText(path),
				catch: (error) => (error instanceof Error ? error.message : String(error)),
			}),
		),
	)
}

class OpenDirectory extends Command.Service<OpenDirectory>()('settings/OpenDirectory', {
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.OpenAppFolder({ folder: 'data' }).pipe(Effect.mapError(({ message }) => message)),
		),
	)
}

export class PickDirectory extends Command.Service<PickDirectory>()('settings/PickDirectory', {
	args: { title: Schema.String },
	success: Schema.NullOr(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) =>
				({ title }) =>
					Effect.map(dialog.openDirectory({ title }), (path) => path ?? null),
		),
	)
}

/** Saves where the App's data goes, which moves it at the next start. */
export class ChangeDirectory extends Command.Service<ChangeDirectory>()(
	'settings/ChangeDirectory',
	{ args: { customDir: Schema.NullOr(Schema.String) }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) =>
			Effect.fn('ChangeDirectory')(
				function* ({ customDir }) {
					const settings = yield* desktop.GetClientSettings()
					yield* desktop.SetClientSettings({ settings: { ...settings, customDir } })
				},
				Effect.mapError(({ message }) => message),
			),
		),
	)
}

/** Keeps the data folder where it is, dropping the move the next start would make. */
export class CancelMove extends Command.Service<CancelMove>()('settings/CancelMove', {
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.CancelDirectoryChange().pipe(Effect.mapError(({ message }) => message)),
		),
	)
}

const normalized = (path: string, caseInsensitive: boolean) => {
	const plain = path.replace(/\\/g, '/').replace(/\/+$/, '')
	return caseInsensitive ? plain.toLowerCase() : plain
}

const DRIVE_ROOTS = [
	/^$/,
	/^[a-z]:$/i,
	/^\/Volumes\/[^/]+$/,
	/^\/mnt\/[^/]+$/,
	/^(\/run)?\/media\/[^/]+\/[^/]+$/,
]

/** What is wrong with moving the data from `current` to `next`; null when nothing is. */
export const checkDirectory = (current: string, next: string, caseInsensitive: boolean) => {
	const from = normalized(current, caseInsensitive)
	const to = normalized(next, caseInsensitive)
	if (from === to) return 'same'
	if (from.startsWith(`${to}/`) || to.startsWith(`${from}/`)) return 'nested'
	return DRIVE_ROOTS.some((root) => root.test(normalized(next, false))) ? 'driveRoot' : null
}

const failed = (reason: string) => Message.Failed({ reason })

/** Resources' app directory: where it is, a move that waits for a restart, and the dialog that moves it. */
export const AppDirectoryNoDeps = Html.component({
	name: 'AppDirectory',
	model: Schema.Struct({
		changing: Schema.Boolean,
		target: Schema.NullOr(Target),
		changeOptions: Schema.Boolean,
		moveOptions: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		directory: { query: WatchAppDirectory, args: () => ({}) },
		client: { query: WatchClientSettings, args: () => ({}) },
		info: { query: GetAppInfo, args: () => ({}) },
		processes: { query: Processes, args: () => ({}) },
	},
}).make({
	init: () => ({ changing: false, target: null, changeOptions: false, moveOptions: false }),
	update: {
		ClickedCopy: ($, { path }) =>
			$.run(
				CopyPath.make({ path }).pipe(
					Command.match({
						onSuccess: () => Message.Copied(),
						onFailure: (reason) => Message.CopyFailed({ reason }),
					}),
				),
			),
		Copied: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(appDirectoryMessages.pathCopied),
						text: $.reads.intl.formatMessage(appDirectoryMessages.pathCopiedText),
						type: 'success',
					},
				}),
			),
		CopyFailed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(appDirectoryMessages.pathCopyFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		ClickedOpenFolder: ($) =>
			$.run(
				OpenDirectory.make().pipe(
					Command.match({ onSuccess: () => Message.Done(), onFailure: failed }),
				),
			),
		ToggledChangeOptions: ($, { open }) => $.evolve({ changeOptions: open }),
		ClickedChange: ($) => $.evolve({ changing: true, target: null }),
		ClickedDefault: ($) =>
			$.evolve({ changing: true, target: { _tag: 'Default' }, changeOptions: false }),
		Hid: ($) => $.evolve({ changing: false, moveOptions: false }),
		ClickedBrowse: ($) =>
			$.run(
				PickDirectory.make({
					title: $.reads.intl.formatMessage(appDirectoryMessages.pickerTitle),
				}).pipe(Command.map((path) => Message.Picked({ path }))),
			),
		Picked: ($, { path }) =>
			path === null ? $.model : $.evolve({ target: { _tag: 'Folder', path } }),
		ToggledMoveOptions: ($, { open }) => $.evolve({ moveOptions: open }),
		ClickedMove: ($, { restart }) =>
			$.model.target === null
				? $.model
				: $.evolve({ changing: false, moveOptions: false }).run(
						ChangeDirectory.make({
							customDir: $.model.target._tag === 'Folder' ? $.model.target.path : null,
						}).pipe(
							Command.match({
								onSuccess: () => Message.Saved({ restart }),
								onFailure: failed,
							}),
						),
					),
		Saved: ($, { restart }) => (restart ? $.run(RestartApp.make().pipe(Command.asNoop)) : $.model),
		ClickedCancelMove: ($) =>
			$.run(
				CancelMove.make().pipe(
					Command.match({ onSuccess: () => Message.Done(), onFailure: failed }),
				),
			),
		ClickedRestart: ($) => $.run(RestartApp.make().pipe(Command.asNoop)),
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { client, info, processes } = h.queries
		const directory = AsyncResult.isSuccess(h.queries.directory) ? h.queries.directory.value : null
		const platform = AsyncResult.isSuccess(info) ? info.value.platform : undefined
		const isDefault = !AsyncResult.isSuccess(client) || client.value.customDir === null
		const busy = h.isRunning(ChangeDirectory) || h.isRunning(CancelMove)
		const playing = AsyncResult.isSuccess(processes) && processes.value.length > 0
		const { target } = model
		const problem =
			directory === null || target?._tag !== 'Folder'
				? null
				: checkDirectory(directory.current, target.path, platform === 'windows')
		const canMove = target !== null && !playing && problem !== 'same' && problem !== 'nested'
		const openLabel =
			platform === 'windows'
				? appDirectoryMessages.openInExplorer
				: platform === 'macos'
					? appDirectoryMessages.openInFinder
					: appDirectoryMessages.openFolder
		const currentPath =
			directory !== null &&
			Button(h, { size: 'lg' })
				.class('w-full !justify-between text-left')
				.on('click', Message.ClickedCopy({ path: directory.current }))
				.children(
					h.span
						.class('min-w-0 truncate text-base font-semibold text-primary')
						.children(directory.current),
					ClipboardCopyIcon(h).class('size-5 shrink-0 text-secondary').attr('aria-hidden', 'true'),
				)
		const change = Button(h, { disabled: directory === null || busy })
			.on('click', Message.ClickedChange())
			.children(FolderSearchIcon(h).attr('aria-hidden', 'true'), t(appDirectoryMessages.change))
		const note = (text: string, color: string) =>
			h.p.key(text).class('m-0 text-sm', color).children(text)
		return h.div.children(
			SettingsRow(h, {
				id: 'app-directory',
				title: t(appDirectoryMessages.title),
				description: t(appDirectoryMessages.description),
				control: h.div.class('flex flex-wrap gap-2').children(
					Button(h, { disabled: directory === null })
						.on('click', Message.ClickedOpenFolder())
						.children(FolderOpenIcon(h).attr('aria-hidden', 'true'), t(openLabel)),
					isDefault
						? change
						: SplitButton(h, {
								key: 'change',
								primary: change,
								menuLabel: t(appDirectoryMessages.moreChangeOptions),
								disabled: busy,
								open: model.changeOptions,
								onOpenChange: (open) => Message.ToggledChangeOptions({ open }),
								options: [
									{
										id: 'change-to-default',
										label: t(appDirectoryMessages.changeToDefault),
										icon: UndoIcon,
										onPick: Message.ClickedDefault(),
									},
								],
							}),
				),
				children: [
					currentPath,
					directory !== null &&
						directory.movingTo !== null &&
						Admonition(h, {
							type: 'warning',
							body: t(appDirectoryMessages.pending, { path: directory.movingTo }),
							actions: [
								h.div
									.class('flex flex-wrap gap-2')
									.children(
										Button(h, { disabled: busy })
											.on('click', Message.ClickedCancelMove())
											.children(
												XIcon(h).attr('aria-hidden', 'true'),
												t(appDirectoryMessages.cancelMove),
											),
										Button(h, { type: 'colored', color: 'red', disabled: busy })
											.on('click', Message.ClickedRestart())
											.children(
												RefreshCwIcon(h).attr('aria-hidden', 'true'),
												t(appDirectoryMessages.moveNow),
											),
									),
							],
						}).class('shadow-none'),
				],
			}),
			NewModal(h, {
				key: 'change-directory',
				props: {
					open: model.changing,
					header: t(appDirectoryMessages.header),
					fade: 'danger',
					maxWidth: '560px',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						Admonition(h, {
							type: 'critical',
							header: t(appDirectoryMessages.warningHeader),
							body: t(appDirectoryMessages.warningBody),
						}).class('shadow-none'),
						h.div
							.class('flex flex-col gap-2')
							.children(
								h.span
									.class('font-semibold text-contrast')
									.children(t(appDirectoryMessages.currentLabel)),
								currentPath,
							),
						h.div.class('flex flex-col gap-2').children(
							h.span
								.class('font-semibold text-contrast')
								.children(t(appDirectoryMessages.newLabel)),
							Button(h, { size: 'lg', disabled: target?._tag === 'Default' })
								.class('w-full !justify-between text-left')
								.on('click', Message.ClickedBrowse())
								.children(
									h.span
										.class(
											'min-w-0 truncate font-semibold',
											target === null ? 'text-secondary' : 'text-primary',
										)
										.attr('title', target?._tag === 'Folder' ? target.path : undefined)
										.children(
											target === null
												? t(appDirectoryMessages.choose)
												: target._tag === 'Folder'
													? target.path
													: t(appDirectoryMessages.changeToDefault),
										),
									FolderSearchIcon(h)
										.class('size-5 shrink-0 text-secondary')
										.attr('aria-hidden', 'true'),
								),
							h.div
								.class('flex flex-col gap-1 empty:hidden')
								.attr('aria-live', 'polite')
								.children(
									playing && note(t(appDirectoryMessages.instancesRunning), 'text-red'),
									problem === 'nested' && note(t(appDirectoryMessages.nested), 'text-red'),
									problem === 'driveRoot' && note(t(appDirectoryMessages.driveRoot), 'text-orange'),
								),
						),
					),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h)
							.on('click', Message.Hid())
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						SplitButton(h, {
							key: 'move',
							type: 'colored',
							color: 'red',
							disabled: !canMove,
							primary: Button(h, { type: 'colored', color: 'red', disabled: !canMove })
								.on('click', Message.ClickedMove({ restart: true }))
								.children(
									RefreshCwIcon(h).attr('aria-hidden', 'true'),
									t(appDirectoryMessages.moveAndRestart),
								),
							menuLabel: t(appDirectoryMessages.moreMoveOptions),
							open: model.moveOptions,
							onOpenChange: (open) => Message.ToggledMoveOptions({ open }),
							options: [
								{
									id: 'move-later',
									label: t(appDirectoryMessages.moveLater),
									icon: ClockIcon,
									onPick: Message.ClickedMove({ restart: false }),
								},
							],
						}),
					),
				},
			}),
		)
	},
})

export const AppDirectory = AppDirectoryNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAppDirectory.layer,
			WatchClientSettings.layer,
			GetAppInfo.layer,
			Processes.layer,
			CopyPath.layer,
			OpenDirectory.layer,
			PickDirectory.layer,
			ChangeDirectory.layer,
			CancelMove.layer,
			RestartApp.layer,
		),
	),
)
