import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Instance, PackExportCandidate } from '@amberite/contracts/engine'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/effect-ui/components/base/Checkbox'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { Textarea } from '@amberite/effect-ui/components/base/inputs/Textarea'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActionFailed } from '../commands.ts'

const messages = defineMessages({
	header: { id: 'app.instance.export.header', defaultMessage: 'Export modpack' },
	name: { id: 'app.instance.export.name', defaultMessage: 'Modpack name' },
	version: { id: 'app.instance.export.version', defaultMessage: 'Version number' },
	description: { id: 'app.instance.export.description', defaultMessage: 'Description' },
	files: { id: 'app.instance.export.files', defaultMessage: 'Files to include' },
	modpack: { id: 'app.instance.export.file-type', defaultMessage: 'Modrinth modpack' },
	export: { id: 'app.instance.export.export', defaultMessage: 'Export' },
	exported: { id: 'app.instance.export.exported', defaultMessage: 'Modpack exported' },
})

/** The files and folders at the top of the instance's folder a modpack can hold. */
class ExportCandidates extends Query.Service<ExportCandidates>()('playing/ExportCandidates', {
	args: { instanceId: Schema.String },
	success: Schema.Array(PackExportCandidate),
	error: ActionFailed,
	staleTime: '10 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.ListPackExportCandidates({ instanceId, parent: null })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message }))),
		),
	)
}

/** Asks where to save the `.mrpack`, then writes it. Answers false when no place was picked. */
class ExportModpack extends Command.Service<ExportModpack>()('playing/ExportModpack', {
	args: {
		instanceId: Schema.String,
		name: Schema.String,
		versionId: Schema.String,
		description: Schema.String,
		include: Schema.Array(Schema.String),
		fileType: Schema.String,
	},
	success: Schema.Boolean,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const dialog = yield* Dialog.Dialog
			return ({ fileType, description, ...pack }) =>
				Effect.gen(function* () {
					const path = yield* dialog.save({
						defaultPath: `${pack.name} ${pack.versionId}.mrpack`,
						filters: [{ name: fileType, extensions: ['mrpack'] }],
					})
					if (path === undefined) return false
					yield* desktop
						.ExportModpack({ ...pack, path, description: description.trim() || null })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
					return true
				})
		}),
	)
}

const Message = UiSchema.TaggedEnum({
	ChangedName: { name: Schema.String },
	ChangedVersion: { versionId: Schema.String },
	ChangedDescription: { description: Schema.String },
	ToggledPath: { path: Schema.String },
	ClickedExport: {},
	Exported: { picked: Schema.Boolean },
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const ExportModpackModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Exports the instance as a Modrinth modpack: a name, version and description, and which of its
 * top-level files and folders go in. Its mods are linked by their Modrinth versions.
 */
const ExportModpackModalNoDeps = Html.component({
	name: 'ExportModpackModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({
		name: Schema.String,
		versionId: Schema.String,
		description: Schema.String,
		/** Paths the user turned away from what the instance would include by default. */
		toggled: Schema.Array(Schema.String),
	}),
	message: Message,
	events: ExportModpackModalEvents,
	reads: { intl: I18n },
	queries: {
		candidates: {
			query: ExportCandidates,
			args: ({ props }) => ({ instanceId: props.instance.id }),
		},
	},
}).make({
	init: ({ props }) => ({
		name: props.instance.name,
		versionId: '1.0.0',
		description: '',
		toggled: [],
	}),
	update: {
		ChangedName: ($, { name }) => $.evolve({ name }),
		ChangedVersion: ($, { versionId }) => $.evolve({ versionId }),
		ChangedDescription: ($, { description }) => $.evolve({ description }),
		ToggledPath: ($, { path }) =>
			$.evolve({
				toggled: $.model.toggled.includes(path)
					? $.model.toggled.filter((each) => each !== path)
					: [...$.model.toggled, path],
			}),
		ClickedExport: ($) => {
			const candidates = AsyncResult.isSuccess($.queries.candidates)
				? $.queries.candidates.value
				: []
			return $.run(
				ExportModpack.make({
					instanceId: $.props.instance.id,
					name: $.model.name.trim(),
					versionId: $.model.versionId.trim(),
					description: $.model.description,
					include: included(candidates, $.model.toggled),
					fileType: $.reads.intl.formatMessage(messages.modpack),
				}).pipe(
					Command.match({
						onSuccess: (picked) => Message.Exported({ picked }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
		},
		Exported: ($, { picked }) =>
			picked
				? $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.exported),
								type: 'success',
								autoCloseMs: 4000,
							},
						}),
					).emit(ExportModpackModalEvents.Closed())
				: $.model,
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
		const candidates = AsyncResult.isSuccess(h.queries.candidates) ? h.queries.candidates.value : []
		const chosen = included(candidates, model.toggled)
		const field = (label: string, input: View.Content<typeof Message.Type>) =>
			h.label
				.class('flex flex-col gap-2')
				.children(h.span.class('font-semibold text-contrast').children(label), input)
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: intl.formatMessage(messages.header),
				width: '560px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					field(
						intl.formatMessage(messages.name),
						Input(h, {
							key: 'name',
							value: model.name,
							onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
						}),
					),
					field(
						intl.formatMessage(messages.version),
						Input(h, {
							key: 'version',
							value: model.versionId,
							onInput: (value) => Message.ChangedVersion({ versionId: String(value ?? '') }),
						}),
					),
					field(
						intl.formatMessage(messages.description),
						Textarea(h, {
							value: model.description,
							onInput: (description) => Message.ChangedDescription({ description }),
						}),
					),
					h.div.class('flex flex-col gap-2').children(
						h.span
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.files)),
						h.div
							.class(
								'flex max-h-60 flex-col gap-1 overflow-y-auto rounded-xl border border-solid border-divider p-3',
							)
							.children(
								candidates.map((candidate) =>
									Checkbox(h, {
										key: `path:${candidate.path}`,
										value: chosen.includes(candidate.path),
										label: candidate.type === 'directory' ? `${candidate.path}/` : candidate.path,
										disabled: candidate.disabled,
										onInput: () => Message.ToggledPath({ path: candidate.path }),
									}),
								),
							),
					),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, {})
						.on('click', Message.RequestedHide())
						.children(intl.formatMessage(commonMessages.cancelButton)),
					Button(h, {
						type: 'colored',
						color: 'brand',
						disabled: model.name.trim() === '' || model.versionId.trim() === '',
						loading: h.isRunning(ExportModpack),
					})
						.on('click', Message.ClickedExport())
						.children(intl.formatMessage(messages.export)),
				),
			},
		})
	},
})

/** The candidates' paths the export holds: each default, flipped where the user toggled it. */
const included = (candidates: ReadonlyArray<PackExportCandidate>, toggled: ReadonlyArray<string>) =>
	candidates
		.filter(
			(candidate) =>
				!candidate.disabled && candidate.defaultSelected !== toggled.includes(candidate.path),
		)
		.map((candidate) => candidate.path)

export const ExportModpackModal = ExportModpackModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(ExportCandidates.layer, ExportModpack.layer)),
)
