import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { FloatingMenu } from '@amberite/effect-ui/components/floating/FloatingMenu'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { formatLoaderLabel } from '@amberite/effect-ui/utils/loaders'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { SetInstanceHidden } from '../commands.ts'

const messages = defineMessages({
	title: { id: 'app.behavior-settings.hidden-instances.title', defaultMessage: 'Hidden instances' },
	description: {
		id: 'app.behavior-settings.hidden-instances.description',
		defaultMessage:
			"Instances you've hidden from your library on this device. Hidden instances aren't synced with your Modrinth account.",
	},
	empty: {
		id: 'app.behavior-settings.hidden-instances.empty',
		defaultMessage: "You haven't hidden any instances yet.",
	},
	moreOptions: {
		id: 'app.behavior-settings.hidden-instances.more-options',
		defaultMessage: 'More options',
	},
	open: { id: 'app.library.instance.open-with-name', defaultMessage: 'Open {name}' },
	showInLibrary: { id: 'app.library.instance.show-in-library', defaultMessage: 'Show in library' },
	couldNotShow: {
		id: 'app.behavior-settings.hidden-instances.show-failed',
		defaultMessage: 'Could not show the instance',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedOpen: { instanceId: Schema.String },
	ClickedShow: { instanceId: Schema.String },
	Shown: {},
	FailedShow: { reason: Schema.String },
})

export const HiddenInstancesSettingsEvents = UiSchema.TaggedEnum({ Opened: {} })

/** Settings' list of the instances hidden from the library, the way to bring one back. */
export const HiddenInstancesSettingsNoDeps = Html.component({
	name: 'HiddenInstancesSettings',
	model: Schema.Null,
	message: Message,
	events: HiddenInstancesSettingsEvents,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		hidden: { query: HiddenInstances, args: () => ({}) },
	},
}).make({
	init: () => null,
	update: {
		ClickedOpen: ($, { instanceId }) =>
			$.emit(HiddenInstancesSettingsEvents.Opened()).run(
				Router.push(AppRoute, {
					_tag: 'InstanceContent',
					params: { id: instanceId },
					search: {},
				}).pipe(Command.asNoop),
			),
		ClickedShow: ($, { instanceId }) =>
			$.run(
				SetInstanceHidden.make({ instanceId, hidden: false }).pipe(
					Command.match({
						onSuccess: () => Message.Shown(),
						onFailure: ({ reason }) => Message.FailedShow({ reason }),
					}),
				),
			),
		Shown: ($) => $.model,
		FailedShow: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotShow),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h) => {
		const intl = h.reads.intl
		const { instances, hidden } = h.queries
		const hiddenIds = new Set(AsyncResult.isSuccess(hidden) ? hidden.value : [])
		const rows = AsyncResult.isSuccess(instances)
			? instances.value.filter(({ id }) => hiddenIds.has(id))
			: []
		return h.section.class('mt-8 border-0 border-t border-solid border-divider pt-6').children(
			h.h2
				.class('m-0 text-xl font-semibold text-contrast')
				.children(intl.formatMessage(messages.title)),
			h.p.class('m-0 mt-1').children(intl.formatMessage(messages.description)),
			rows.length === 0
				? h.p
						.class('m-0 mx-auto mt-6 text-center text-sm text-secondary')
						.children(intl.formatMessage(messages.empty))
				: h.div.class('mt-4 flex flex-col gap-2').children(
						rows.map((instance) =>
							h.div
								.key(instance.id)
								.class(
									'relative flex items-center gap-3 rounded-xl bg-surface-3 p-3 transition-[filter] hover:brightness-110',
								)
								.children(
									h.button
										.attrs({
											type: 'button',
											'aria-label': intl.formatMessage(messages.open, { name: instance.name }),
										})
										.class(
											'absolute inset-0 cursor-pointer rounded-xl border-none bg-transparent -outline-offset-2',
										)
										.on('click', Message.ClickedOpen({ instanceId: instance.id })),
									InstanceIcon(h, {
										props: {
											instanceId: instance.id,
											name: instance.name,
											iconPath: instance.iconPath,
											size: '56px',
											class: 'shrink-0 !rounded-2xl',
										},
									}),
									h.div
										.class('flex min-w-0 flex-1 flex-col gap-0.5')
										.children(
											h.span.class('truncate font-semibold text-contrast').children(instance.name),
											h.span
												.class('truncate text-sm font-medium text-secondary')
												.children(`${formatLoaderLabel(instance.loader)} ${instance.gameVersion}`),
										),
									h.div.class('relative z-[1] shrink-0').children(
										FloatingMenu(h, {
											key: `more:${instance.id}`,
											props: {
												label: intl.formatMessage(messages.moreOptions),
												align: 'end',
												closeOnClick: true,
												class:
													'flex size-8 cursor-pointer items-center justify-center rounded-full border-none bg-transparent text-primary hover:bg-surface-5 hover:text-contrast',
											},
											slots: {
												default: MoreVerticalIcon(h).class('size-5'),
												popper: h.div
													.attr('role', 'menu')
													.class('flex min-w-44 flex-col p-1')
													.children(
														h.button
															.attrs({ type: 'button', role: 'menuitem' })
															.class(
																'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-surface-5 hover:text-contrast',
															)
															.on('click', Message.ClickedShow({ instanceId: instance.id }))
															.children(
																EyeIcon(h).class('size-5'),
																intl.formatMessage(messages.showInLibrary),
															),
													),
											},
										}),
									),
								),
						),
					),
		)
	},
})

export const HiddenInstancesSettings = HiddenInstancesSettingsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(LocalInstances.layer, HiddenInstances.layer, SetInstanceHidden.layer),
	),
)
