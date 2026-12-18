import { Where } from '@amberite/client-runtime/instances'
import { GetProjectVersions } from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { heldFile } from '../content.ts'
import { engines, onEngine } from '../engineCall.ts'

const messages = defineMessages({
	header: { id: 'content.switch-version.header', defaultMessage: 'Switch version' },
	search: {
		id: 'content.content-updater.search-version-placeholder',
		defaultMessage: 'Search versions...',
	},
	loading: {
		id: 'content.content-updater.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	none: {
		id: 'content.switch-version.none',
		defaultMessage: 'No versions of this project run on this instance.',
	},
	installed: { id: 'content.content-updater.installed', defaultMessage: 'Installed' },
	switch: { id: 'content.switch-version.switch', defaultMessage: 'Switch version' },
	failed: { id: 'content.switch-version.failed', defaultMessage: 'Could not switch the version' },
})

/** The file whose version the modal switches. */
export const SwitchTarget = Schema.Struct({
	path: Schema.String,
	projectId: Schema.String,
	versionId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	gameVersion: Schema.String,
	/** Only a mod runs on the instance's loader, as in Browse; null for anything else. */
	loader: Schema.NullOr(Schema.String),
})
export type SwitchTarget = typeof SwitchTarget.Type

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Picked: { versionId: Schema.String },
	ClickedSwitch: {},
	Switched: {},
	Failed: { reason: Schema.String },
	Hid: {},
})

export const SwitchVersionModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** Replaces the file with another version of its project; the list's watch shows the new file. */
export class SwitchVersion extends Command.Service<SwitchVersion>()('content/SwitchVersion', {
	args: {
		where: Where,
		instanceId: Schema.String,
		projectPath: Schema.String,
		versionId: Schema.String,
		/** The project's name, for saying why its file could not change. */
		title: Schema.String,
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, title, ...file }) =>
					onEngine(where, (engine) => engine.SwitchProjectVersion(file)).pipe(
						Effect.as(Message.Switched()),
						Effect.catchTags({
							FileBusy: () => Effect.succeed(Message.Failed({ reason: heldFile(where, title) })),
						}),
						Effect.catchCause((cause) =>
							Effect.succeed(Message.Failed({ reason: causeMessage(cause) })),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Picks another version of one file's project, among those that run on the instance. The parent
 * owns `target` and clears it on `Closed`.
 */
export const SwitchVersionModal = Html.component({
	name: 'SwitchVersionModal',
	props: Schema.Struct({
		where: Where,
		instanceId: Schema.String,
		target: Schema.NullOr(SwitchTarget),
	}),
	model: Schema.Struct({ search: Schema.String, picked: Schema.NullOr(Schema.String) }),
	message: Message,
	events: SwitchVersionModalEvents,
	reads: { intl: I18n },
	queries: {
		versions: {
			queryMany: GetProjectVersions,
			args: ({ props: { target } }) =>
				target === null
					? []
					: [
							{
								id: target.projectId,
								gameVersions: [target.gameVersion],
								...(target.loader === null ? {} : { loaders: [target.loader] }),
							},
						],
		},
	},
})
	.make({
		init: () => ({ search: '', picked: null }),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Picked: ($, { versionId }) => $.evolve({ picked: versionId }),
			ClickedSwitch: ($) => {
				const { target, where, instanceId } = $.props
				return target === null || $.model.picked === null
					? $.model
					: $.run(
							SwitchVersion.make({
								where,
								instanceId,
								projectPath: target.path,
								versionId: $.model.picked,
								title: target.title,
							}),
						)
			},
			Switched: ($) =>
				$.evolve({ search: '', picked: null }).emit(SwitchVersionModalEvents.Closed()),
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
			Hid: ($) => $.evolve({ search: '', picked: null }).emit(SwitchVersionModalEvents.Closed()),
		},
		view: (h, { search, picked }) => {
			const intl = h.reads.intl
			const { target } = h.props
			const running = h.isRunning(SwitchVersion)
			const result = h.queries.versions[0]?.result
			const query = search.trim().toLowerCase()
			return NewModal(h, {
				props: {
					open: target !== null,
					header: intl.formatMessage(messages.header),
					width: '560px',
					maxWidth: '560px',
					disableClose: running,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-4').children(
						target !== null &&
							h.div.class('flex items-center gap-3').children(
								Avatar(h, {
									key: 'icon',
									props: {
										src: target.iconUrl,
										alt: target.title,
										size: '2.5rem',
										tintBy: target.projectId,
										noShadow: true,
									},
								}),
								h.span.class('truncate font-semibold text-contrast').children(target.title),
							),
						Input(h, {
							key: 'search',
							value: search,
							icon: SearchIcon,
							clearable: true,
							wrapperClass: 'w-full',
							placeholder: intl.formatMessage(messages.search),
							onInput: (value) => Message.Searched({ search: String(value ?? '') }),
							onClear: Message.Searched({ search: '' }),
						}),
						h.div
							.attr('role', 'listbox')
							.attr('aria-label', intl.formatMessage(messages.header))
							.class('flex h-[min(360px,50vh)] flex-col gap-1 overflow-y-auto')
							.children(
								result === undefined || AsyncResult.isInitial(result)
									? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.loading))
									: AsyncResult.isFailure(result)
										? h.p.class('m-0 text-red').attr('role', 'alert').children(String(result.cause))
										: result.value.length === 0
											? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.none))
											: result.value
													.filter(
														(version) =>
															query === '' || version.versionNumber.toLowerCase().includes(query),
													)
													.map((version) => {
														const installed = version.id === target?.versionId
														return h.button
															.key(version.id)
															.attr('type', 'button')
															.attr('role', 'option')
															.attr('aria-selected', picked === version.id ? 'true' : 'false')
															.attr('disabled', installed || running ? '' : undefined)
															.class(
																'flex h-10 shrink-0 cursor-pointer items-center justify-between gap-2 rounded-xl border-0 px-4 text-left disabled:cursor-default',
																picked === version.id
																	? 'bg-brand-highlight'
																	: 'bg-transparent hover:bg-button-bg disabled:hover:bg-transparent',
															)
															.on('click', Message.Picked({ versionId: version.id }))
															.children(
																h.span
																	.class('min-w-0 truncate font-semibold text-contrast')
																	.children(version.versionNumber),
																installed &&
																	h.span
																		.class(
																			'shrink-0 rounded-full border border-solid border-brand bg-brand-highlight px-2.5 py-0.5 text-sm font-medium text-brand',
																		)
																		.children(intl.formatMessage(messages.installed)),
															)
													}),
							),
						h.div.class('flex justify-end gap-2').children(
							Button(h, { type: 'outlined', disabled: running })
								.on('click', Message.Hid())
								.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
							Button(h, { type: 'colored', color: 'brand', disabled: running || picked === null })
								.on('click', Message.ClickedSwitch())
								.children(ArrowLeftRightIcon(h), intl.formatMessage(messages.switch)),
						),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(SwitchVersion.layer, GetProjectVersions.layer)))
