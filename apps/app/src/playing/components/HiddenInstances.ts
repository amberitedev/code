import { HiddenInstances } from '@amberite/client-runtime/queries/playing/HiddenInstances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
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
		id: 'app.behavior-settings.hidden-instances.amberite-description',
		defaultMessage:
			"Instances you've hidden from your library on this device. Hidden instances aren't synced with your Amberite account.",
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
	ToggledMenu: { instanceId: Schema.NullOr(Schema.String) },
	ClickedShow: { instanceId: Schema.String },
	Shown: {},
	FailedShow: { reason: Schema.String },
})

const HiddenInstancesSettingsEvents = UiSchema.TaggedEnum({ Opened: {} })

/** Settings' list of the instances hidden from the library, the way to bring one back. */
export const HiddenInstancesSettingsNoDeps = Html.component({
	name: 'HiddenInstancesSettings',
	/** The instance whose menu is open. */
	model: Schema.NullOr(Schema.String),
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
		ToggledMenu: ($, { instanceId }) => $.set(instanceId),
		ClickedShow: ($, { instanceId }) =>
			$.set(null).run(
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
	view: (h, menu) => {
		const intl = h.reads.intl
		const { instances, hidden } = h.queries
		const hiddenIds = new Set(AsyncResult.isSuccess(hidden) ? hidden.value : [])
		const rows = AsyncResult.isSuccess(instances)
			? instances.value.filter(({ id }) => hiddenIds.has(id))
			: []
		return h.section.class('mt-8 border-0 border-t border-solid border-surface-5 pt-6').children(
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
									'relative flex items-center gap-3 rounded-[20px] bg-surface-3 p-3 transition-[filter] hover:brightness-110',
								)
								.children(
									h.button
										.attrs({
											type: 'button',
											'aria-label': intl.formatMessage(messages.open, { name: instance.name }),
										})
										.class(
											'absolute inset-0 cursor-pointer rounded-[20px] border-none bg-transparent -outline-offset-2',
										)
										.on('click', Message.ClickedOpen({ instanceId: instance.id })),
									InstanceIcon(h, {
										key: instance.id,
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
										ActionMenu(h, {
											key: `more:${instance.id}`,
											label: intl.formatMessage(messages.moreOptions),
											open: menu === instance.id,
											onOpenChange: (open) =>
												Message.ToggledMenu({ instanceId: open ? instance.id : null }),
											options: [
												{
													id: 'show',
													label: intl.formatMessage(messages.showInLibrary),
													icon: EyeIcon,
													onPick: Message.ClickedShow({ instanceId: instance.id }),
												},
											],
											view: (triggers) =>
												triggers
													.button(
														IconButton(h, {
															label: intl.formatMessage(messages.moreOptions),
															type: 'quiet',
														}),
													)
													.children(MoreVerticalIcon(h).class('size-5')),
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
