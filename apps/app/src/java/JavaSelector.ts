import { JavaVersion } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonGroup } from '@amberite/ui/components/base/buttons/ButtonGroup'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Table } from '@amberite/ui/components/base/Table'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XCircleIcon from '@modrinth/assets/icons/x-circle.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'

import {
	BrowseJava,
	CopyJavaPath,
	FoundJavaInstalls,
	InstallJava,
	JavaAt,
	javaStatus,
	ReadJava,
	RefreshJavaInstalls,
} from './java.ts'

const messages = defineMessages({
	pathPlaceholder: { id: 'app.java-selector.path.placeholder', defaultMessage: '/path/to/java' },
	notSet: { id: 'app.java-selector.not-set', defaultMessage: 'No Java selected' },
	copyPath: { id: 'app.java-selector.copy-path', defaultMessage: 'Copy path' },
	pathCopiedTitle: { id: 'app.java-selector.path-copied-title', defaultMessage: 'Path copied' },
	pathCopiedText: {
		id: 'app.java-selector.path-copied-text',
		defaultMessage: 'The Java path has been copied to your clipboard.',
	},
	copyFailedTitle: {
		id: 'app.java-selector.copy-failed-title',
		defaultMessage: 'Failed to copy path',
	},
	valid: { id: 'app.java-selector.valid', defaultMessage: 'Valid' },
	invalid: { id: 'app.java-selector.invalid', defaultMessage: 'Invalid' },
	installJava: { id: 'app.java-selector.install-java', defaultMessage: 'Install Java {version}' },
	installing: { id: 'app.java-selector.installing', defaultMessage: 'Installing...' },
	browse: { id: 'app.java-selector.browse', defaultMessage: 'Browse' },
	moreOptions: { id: 'app.java-selector.more-options', defaultMessage: 'More Java options' },
	detect: { id: 'app.java-selector.detect', defaultMessage: 'Detect' },
	editPath: { id: 'app.java-selector.edit-path', defaultMessage: 'Edit path' },
	detectTitle: { id: 'app.java-detection.title', defaultMessage: 'Select Java installation' },
	versionColumn: { id: 'app.java-detection.columns.version', defaultMessage: 'Version' },
	pathColumn: { id: 'app.java-detection.columns.path', defaultMessage: 'Path' },
	actionsColumn: { id: 'app.java-detection.columns.actions', defaultMessage: 'Actions' },
	selected: { id: 'app.java-detection.selected', defaultMessage: 'Selected' },
	select: { id: 'app.java-detection.select', defaultMessage: 'Select' },
	noInstallationsFound: {
		id: 'app.java-detection.no-installations-found',
		defaultMessage: 'No Java installations found.',
	},
	cancel: { id: 'app.java-detection.cancel', defaultMessage: 'Cancel' },
})

/** The characters of a path that the copy button has room for. */
const PATH_FITS = 28

const DetectionEvents = UiSchema.TaggedEnum({ Picked: { java: JavaVersion }, Hide: {} })

const DetectionMessage = UiSchema.TaggedEnum({
	ClickedSelect: { java: JavaVersion },
	ClickedRefresh: {},
	RequestedHide: {},
})

/** The Java installs found on this computer, to pick one from. */
const JavaDetectionModalNoDeps = Html.component({
	name: 'JavaDetectionModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		version: Schema.NullOr(Schema.Number),
		currentPath: Schema.String,
	}),
	model: Schema.Null,
	message: DetectionMessage,
	events: DetectionEvents,
	reads: { intl: I18n },
	queries: {
		installs: {
			query: FoundJavaInstalls,
			args: ({ props }) => (props.open ? { version: props.version } : undefined),
		},
	},
}).make({
	init: () => null,
	update: {
		ClickedSelect: ($, { java }) => $.emit(DetectionEvents.Picked({ java })),
		ClickedRefresh: ($) => $.run(RefreshJavaInstalls.make({ version: $.props.version })),
		RequestedHide: ($) => $.emit(DetectionEvents.Hide()),
	},
	view: (h) => {
		const intl = h.reads.intl
		const { installs } = h.queries
		const rows = AsyncResult.isSuccess(installs) ? installs.value : []
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: intl.formatMessage(messages.detectTitle),
				hasActions: true,
			},
			onEmit: { Hide: () => DetectionMessage.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: Table(h, {
					noShadow: true,
					columns: [
						{ key: 'version', label: intl.formatMessage(messages.versionColumn), width: '9rem' },
						{ key: 'path', label: intl.formatMessage(messages.pathColumn) },
						{
							key: 'actions',
							label: intl.formatMessage(messages.actionsColumn),
							align: 'right',
							width: '10rem',
						},
					],
					data: rows,
					rowKey: 'path',
					cells: {
						version: ({ row }) => [
							h.span.class('font-semibold text-primary').children(row.version),
						],
						path: ({ row }) => [
							HoverTip(h, {
								key: `path:${row.path}`,
								text: row.path,
								labelled: false,
								class: 'w-full min-w-0',
								trigger: h.span
									.class('block min-w-0 truncate font-mono text-xs')
									.children(row.path),
							}),
						],
						actions: ({ row }) => [
							h.div.class('flex items-center justify-end').children(
								row.path === h.props.currentPath
									? Button(h, { disabled: true }).children(
											CheckIcon(h),
											intl.formatMessage(messages.selected),
										)
									: Button(h)
											.on('click', DetectionMessage.ClickedSelect({ java: row }))
											.children(PlusIcon(h), intl.formatMessage(messages.select)),
							),
						],
					},
					emptyState: [
						AsyncResult.isFailure(installs) && !AsyncResult.isWaiting(installs)
							? h.div
									.key('failed')
									.class('p-4')
									.children(
										Button(h)
											.on('click', DetectionMessage.ClickedRefresh())
											.children(intl.formatMessage(commonMessages.refreshButton)),
									)
							: AsyncResult.isSuccess(installs)
								? h.div
										.key('none')
										.class('p-4 text-secondary')
										.children(intl.formatMessage(messages.noInstallationsFound))
								: h.div
										.key('loading')
										.attr('role', 'status')
										.class('flex items-center gap-2 p-4 text-secondary')
										.children(
											SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
											intl.formatMessage(commonMessages.loadingLabel),
										),
					],
				}),
				actions: h.div
					.class('flex justify-end')
					.children(
						Button(h)
							.on('click', DetectionMessage.RequestedHide())
							.children(XIcon(h), intl.formatMessage(messages.cancel)),
					),
			},
		})
	},
})

const JavaDetectionModal = JavaDetectionModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(FoundJavaInstalls.layer, RefreshJavaInstalls.layer)),
)

const JavaSelectorEvents = UiSchema.TaggedEnum({
	/** The user chose this Java. */
	Selected: { java: JavaVersion },
	/** The user emptied the path. */
	Cleared: {},
})

const Message = UiSchema.TaggedEnum({
	ClickedCopy: {},
	Copied: {},
	ClickedInstall: {},
	ClickedDetect: {},
	ClosedDetect: {},
	ToggledMenu: { open: Schema.Boolean },
	ClickedBrowse: {},
	Browsed: { path: Schema.NullOr(Schema.String) },
	ClickedEdit: {},
	Typed: { value: Schema.String },
	CommittedPath: {},
	CancelledEdit: {},
	Chose: { java: JavaVersion },
	Failed: { title: Schema.String, reason: Schema.String },
	Focused: {},
})

const PathInput = Html.ref('JavaSelectorPath', 'input')
const focusPath = HtmlCommand.focus(PathInput, () => Message.Focused())
const selectPath = HtmlCommand.select(PathInput, () => Message.Focused())

/**
 * A Java path with its checks: copy it, install the Java of `version`, detect the ones on this
 * computer, browse for one or type it. One row, which its owner pads or puts in a card. The owner
 * keeps `path` and saves on `Selected`.
 */
const JavaSelectorView = Html.component({
	name: 'JavaSelector',
	props: Schema.Struct({
		path: Schema.String,
		/** The major version this path is for; any Java counts when `null`. */
		version: Schema.NullOr(Schema.Number),
		disabled: Schema.optional(Schema.Boolean),
		placeholder: Schema.optional(Schema.String),
		/** Names the path in front of its status. */
		title: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		editing: Schema.Boolean,
		draft: Schema.String,
		menuOpen: Schema.Boolean,
		detecting: Schema.Boolean,
	}),
	message: Message,
	events: JavaSelectorEvents,
	reads: { intl: I18n },
	queries: {
		java: {
			query: JavaAt,
			args: ({ props }) => (props.path === '' ? undefined : { path: props.path }),
		},
	},
}).make({
	init: () => ({ editing: false, draft: '', menuOpen: false, detecting: false }),
	update: {
		ClickedCopy: ($) =>
			$.run(
				CopyJavaPath.make({ path: $.props.path }).pipe(
					Command.match({
						onSuccess: () => Message.Copied(),
						onFailure: ({ reason }) =>
							Message.Failed({
								title: $.reads.intl.formatMessage(messages.copyFailedTitle),
								reason,
							}),
					}),
				),
			),
		Copied: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						type: 'success',
						title: $.reads.intl.formatMessage(messages.pathCopiedTitle),
						text: $.reads.intl.formatMessage(messages.pathCopiedText),
					},
				}),
			),
		ClickedInstall: ($) =>
			$.props.version === null
				? $.model
				: $.evolve({ menuOpen: false }).run(
						InstallJava.make({ version: $.props.version }).pipe(
							Command.match({
								onSuccess: (java) => Message.Chose({ java }),
								onFailure: ({ reason }) =>
									Message.Failed({
										title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
										reason,
									}),
							}),
						),
					),
		ClickedDetect: ($) => $.evolve({ detecting: true }),
		ClosedDetect: ($) => $.evolve({ detecting: false }),
		ToggledMenu: ($, { open }) => $.evolve({ menuOpen: open }),
		ClickedBrowse: ($) =>
			$.evolve({ menuOpen: false }).run(
				BrowseJava.make().pipe(Command.map((path) => Message.Browsed({ path }))),
			),
		Browsed: ($, { path }) =>
			path === null
				? $.model
				: $.run(
						ReadJava.make({ path, version: $.props.version }).pipe(
							Command.map((java) => Message.Chose({ java })),
						),
					),
		ClickedEdit: ($) =>
			$.evolve({ menuOpen: false, editing: true, draft: $.props.path }).run(focusPath, selectPath),
		Typed: ($, { value }) => $.evolve({ draft: value }),
		CommittedPath: ($) => {
			if (!$.model.editing) return $.model
			const path = $.model.draft.trim()
			const done = $.evolve({ editing: false })
			if (path === $.props.path) return done
			if (path === '') return done.emit(JavaSelectorEvents.Cleared())
			return done.run(
				ReadJava.make({ path, version: $.props.version }).pipe(
					Command.map((java) => Message.Chose({ java })),
				),
			)
		},
		CancelledEdit: ($) => $.evolve({ editing: false }),
		Chose: ($, { java }) =>
			$.evolve({ detecting: false }).emit(JavaSelectorEvents.Selected({ java })),
		Failed: ($, { title, reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: { type: 'error', title, text: reason } }),
			),
		Focused: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { path, version } = h.props
		const disabled = h.props.disabled === true
		const { java } = h.queries
		const status = javaStatus(path, AsyncResult.isSuccess(java) ? java.value : undefined, version)
		const installing = h.isRunning(InstallJava)
		const checked = status === 'valid' || status === 'invalid'
		const installLabel = intl.formatMessage(
			installing ? messages.installing : messages.installJava,
			{ version: version ?? 0 },
		)
		return h.div.class('flex flex-col gap-3').children(
			h.div.class('flex flex-wrap items-center justify-between gap-x-6 gap-y-3').children(
				h.div.class('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5').children(
					h.props.title !== undefined &&
						h.h3.class('m-0 text-lg font-semibold text-contrast').children(h.props.title),
					path === ''
						? h.span
								.key('not-set')
								.class('text-secondary')
								.children(intl.formatMessage(messages.notSet))
						: checked &&
								h.span
									.key('status')
									.class(
										'flex items-center gap-1.5 font-medium',
										status === 'valid' ? 'text-green' : 'text-red',
									)
									.children(
										(status === 'valid' ? CheckCircleIcon : XCircleIcon)(h).class('size-4'),
										intl.formatMessage(status === 'valid' ? messages.valid : messages.invalid),
									),
				),
				h.div.class('flex flex-wrap items-center gap-2').children(
					path !== '' &&
						Tooltip(h, {
							key: 'copy-path',
							text: path,
							trigger: Button(h)
								.attr('aria-label', intl.formatMessage(messages.copyPath))
								.on('click', Message.ClickedCopy())
								.children(
									// Its end says which Java it is, so a long path fades out at its start.
									h.span
										.class(
											'flex max-w-60 justify-end overflow-hidden font-normal whitespace-nowrap text-secondary',
											path.length > PATH_FITS &&
												'[mask-image:linear-gradient(to_right,transparent,black_6rem)]',
										)
										.children(h.span.children(path)),
									ClipboardCopyIcon(h).attr('aria-hidden', 'true'),
								),
						}),
					version !== null &&
						(status === 'empty' || status === 'invalid') &&
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled,
							loading: installing,
						})
							.on('click', Message.ClickedInstall())
							.children(DownloadIcon(h), installLabel),
					ActionMenu(h, {
						key: 'java-options',
						label: intl.formatMessage(messages.moreOptions),
						open: model.menuOpen,
						onOpenChange: (open) => Message.ToggledMenu({ open }),
						options: [
							...(version !== null && status === 'valid'
								? [
										{
											id: 'install',
											label: intl.formatMessage(messages.installJava, { version }),
											icon: DownloadIcon,
											disabled: installing,
											onPick: Message.ClickedInstall(),
										},
									]
								: []),
							{
								id: 'browse',
								label: intl.formatMessage(messages.browse),
								icon: FolderSearchIcon,
								onPick: Message.ClickedBrowse(),
							},
							{
								id: 'edit-path',
								label: intl.formatMessage(messages.editPath),
								icon: EditIcon,
								onPick: Message.ClickedEdit(),
							},
						],
						view: (triggers) =>
							ButtonGroup(h).children(
								Button(h, { disabled })
									.on('click', Message.ClickedDetect())
									.children(SearchIcon(h), intl.formatMessage(messages.detect)),
								triggers
									.button(
										IconButton(h, {
											label: intl.formatMessage(messages.moreOptions),
											disabled,
										}),
									)
									.children(DropdownIcon(h)),
							),
					}),
				),
			),
			model.editing &&
				Input(h, {
					key: 'java-path',
					value: model.draft,
					autocomplete: 'off',
					placeholder: h.props.placeholder ?? intl.formatMessage(messages.pathPlaceholder),
					wrapperClass: 'w-full',
					onInput: (value) => Message.Typed({ value: String(value ?? '') }),
					input: (input) =>
						input
							.ref(PathInput)
							.on('keydown', ({ key }) =>
								key === 'Enter'
									? Message.CommittedPath()
									: key === 'Escape'
										? Message.CancelledEdit()
										: undefined,
							)
							.on('blur', Message.CommittedPath()),
				}),
			JavaDetectionModal(h, {
				key: 'detect',
				props: { open: model.detecting, version, currentPath: path },
				onEmit: {
					Picked: ({ java }) => Message.Chose({ java }),
					Hide: () => Message.ClosedDetect(),
				},
			}),
		)
	},
})

export const JavaSelector = JavaSelectorView.pipe(
	Component.provide(
		Layer.mergeAll(
			JavaAt.layer,
			InstallJava.layer,
			ReadJava.layer,
			BrowseJava.layer,
			CopyJavaPath.layer,
		),
	),
)
