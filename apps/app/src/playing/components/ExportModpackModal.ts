import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Instance, PackExportCandidate } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Textarea } from '@amberite/ui/components/base/inputs/Textarea'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AddedPopup, Popups } from '../../shell/popups.ts'
import { ActionFailed } from '../commands.ts'

const messages = defineMessages({
	header: { id: 'app.export-modal.header', defaultMessage: 'Export modpack' },
	name: { id: 'app.export-modal.modpack-name-label', defaultMessage: 'Modpack name' },
	namePlaceholder: {
		id: 'app.export-modal.modpack-name-placeholder',
		defaultMessage: 'Modpack name',
	},
	version: { id: 'app.export-modal.version-number-label', defaultMessage: 'Version number' },
	versionPlaceholder: {
		id: 'app.export-modal.version-number-placeholder',
		defaultMessage: '1.0.0',
	},
	descriptionPlaceholder: {
		id: 'app.export-modal.description-placeholder',
		defaultMessage: 'Enter modpack description...',
	},
	modpack: { id: 'app.instance.export.file-type', defaultMessage: 'Modrinth modpack' },
	export: { id: 'app.export-modal.export-button', defaultMessage: 'Export' },
})

/** The files and folders a modpack can hold in `parent`, or at the top of the instance's folder. */
class ExportCandidates extends Query.Service<ExportCandidates>()('playing/ExportCandidates', {
	args: { instanceId: Schema.String, parent: Schema.NullOr(Schema.String) },
	success: Schema.Array(PackExportCandidate),
	error: ActionFailed,
	staleTime: '10 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, parent }) =>
					engine
						.ListPackExportCandidates({ instanceId, parent })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message }))),
		),
	)
}

/** Asks where to save the `.mrpack`, then writes it. Answers where it went, or null when no place was picked. */
export class ExportModpack extends Command.Service<ExportModpack>()('playing/ExportModpack', {
	args: {
		instanceId: Schema.String,
		name: Schema.String,
		versionId: Schema.String,
		description: Schema.String,
		include: Schema.Array(Schema.String),
		fileType: Schema.String,
	},
	success: Schema.NullOr(Schema.String),
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const dialog = yield* Dialog.Dialog
			return ({ fileType, description, ...pack }) =>
				Effect.gen(function* () {
					const path = yield* dialog.save({
						defaultPath: `${`${pack.name} ${pack.versionId}`.replace(/[<>:"/\\|?*]/g, '_')}.mrpack`,
						filters: [{ name: fileType, extensions: ['mrpack'] }],
					})
					if (path === undefined) return null
					yield* desktop
						.ExportModpack({ ...pack, path, description: description.trim() || null })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
					return path
				})
		}),
	)
}

const Message = UiSchema.TaggedEnum({
	ChangedName: { name: Schema.String },
	ChangedVersion: { versionId: Schema.String },
	ChangedDescription: { description: Schema.String },
	ChangedFiles: { selected: Schema.Array(Schema.String) },
	OpenedFolder: { path: Schema.String },
	ClickedExport: {},
	Exported: { path: Schema.NullOr(Schema.String) },
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const ExportModpackModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Exports the instance as a Modrinth modpack: a name, version and description, and which of its
 * files and folders go in. Its mods are linked by their Modrinth versions.
 */
export const ExportModpackModalNoDeps = Html.component({
	name: 'ExportModpackModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({
		name: Schema.String,
		versionId: Schema.String,
		description: Schema.String,
		/** The files and folders picked. Null until the user picks, for what goes in by default. */
		selected: Schema.NullOr(Schema.Array(Schema.String)),
		/** The folders opened so far, whose files are listed too. */
		opened: Schema.Array(Schema.String),
	}),
	message: Message,
	events: ExportModpackModalEvents,
	reads: { intl: I18n },
	queries: {
		candidates: {
			queryMany: ExportCandidates,
			args: ({ props, model }) =>
				[null, ...model.opened].map((parent) => ({ instanceId: props.instance.id, parent })),
		},
	},
}).make({
	init: ({ props }) => ({
		name: props.instance.name,
		versionId: '1.0.0',
		description: '',
		selected: null,
		opened: [],
	}),
	update: {
		ChangedName: ($, { name }) => $.evolve({ name }),
		ChangedVersion: ($, { versionId }) => $.evolve({ versionId }),
		ChangedDescription: ($, { description }) => $.evolve({ description }),
		ChangedFiles: ($, { selected }) => $.evolve({ selected }),
		OpenedFolder: ($, { path }) =>
			path === '' || $.model.opened.includes(path)
				? $.model
				: $.evolve({ opened: [...$.model.opened, path] }),
		ClickedExport: ($) =>
			$.run(
				ExportModpack.make({
					instanceId: $.props.instance.id,
					name: $.model.name.trim(),
					versionId: $.model.versionId.trim(),
					description: $.model.description,
					include: $.model.selected ?? defaultsOf($.queries.candidates),
					fileType: $.reads.intl.formatMessage(messages.modpack),
				}).pipe(
					Command.match({
						onSuccess: (path) => Message.Exported({ path }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		Exported: ($, { path }) =>
			path === null
				? $.model
				: $.send(Popups, AddedPopup.ExportComplete({ path })).emit(
						ExportModpackModalEvents.Closed(),
					),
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
		RequestedHide: ($) => $.emit(ExportModpackModalEvents.Closed()),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const field = (label: string, input: View.Content<typeof Message.Type>) =>
			h.label
				.class('flex min-w-0 flex-col gap-2')
				.children(h.span.class('font-semibold text-contrast').children(label), input)
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: intl.formatMessage(messages.header),
				width: '46rem',
				maxWidth: '46rem',
				scrollable: true,
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					h.div.class('grid grid-cols-2 gap-4').children(
						field(
							intl.formatMessage(messages.name),
							Input(h, {
								key: 'name',
								value: model.name,
								placeholder: intl.formatMessage(messages.namePlaceholder),
								clearable: true,
								wrapperClass: 'w-full',
								onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
							}),
						),
						field(
							intl.formatMessage(messages.version),
							Input(h, {
								key: 'version',
								value: model.versionId,
								placeholder: intl.formatMessage(messages.versionPlaceholder),
								clearable: true,
								wrapperClass: 'w-full',
								onInput: (value) => Message.ChangedVersion({ versionId: String(value ?? '') }),
							}),
						),
					),
					field(
						intl.formatMessage(commonMessages.descriptionLabel),
						Textarea(h, {
							value: model.description,
							placeholder: intl.formatMessage(messages.descriptionPlaceholder),
							wrapperClass: 'w-full',
							onInput: (description) => Message.ChangedDescription({ description }),
						}),
					),
					FileTreeSelect(h, {
						key: 'files',
						props: {
							items: h.queries.candidates.flatMap(({ result }) =>
								AsyncResult.isSuccess(result) ? result.value : [],
							),
							selected: model.selected ?? defaultsOf(h.queries.candidates),
							showModified: true,
							class: 'min-w-0 overflow-clip rounded-[20px] border border-solid border-surface-4',
						},
						onEmit: {
							Changed: ({ selected }) => Message.ChangedFiles({ selected }),
							Opened: ({ path }) => Message.OpenedFolder({ path }),
						},
					}),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, { type: 'outlined' })
						.on('click', Message.RequestedHide())
						.children(
							XIcon(h).attr('aria-hidden', 'true'),
							intl.formatMessage(commonMessages.cancelButton),
						),
					Button(h, {
						type: 'colored',
						color: 'brand',
						disabled: model.name.trim() === '' || model.versionId.trim() === '',
						loading: h.isRunning(ExportModpack),
					})
						.on('click', Message.ClickedExport())
						.children(
							PackageIcon(h).attr('aria-hidden', 'true'),
							intl.formatMessage(messages.export),
						),
				),
			},
		})
	},
})

/** What goes in when the user picks nothing, by the top of the instance's folder. */
const defaultsOf = (
	listings: ReadonlyArray<{
		readonly args: typeof ExportCandidates.args.Type
		readonly result: AsyncResult.AsyncResult<typeof ExportCandidates.success.Type, unknown>
	}>,
) =>
	listings.flatMap(({ args, result }) =>
		args.parent === null && AsyncResult.isSuccess(result)
			? result.value.flatMap((candidate) =>
					candidate.defaultSelected && !candidate.disabled ? [candidate.path] : [],
				)
			: [],
	)

export const ExportModpackModal = ExportModpackModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(ExportCandidates.layer, ExportModpack.layer)),
)
