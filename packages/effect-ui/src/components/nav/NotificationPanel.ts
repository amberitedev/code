import './NotificationPanel.css'

import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import XCircleIcon from '@modrinth/assets/icons/x-circle.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, type Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import type { ToastItem, ToastProvider } from 'effect/ui/kit'

import { IconButton } from '../base/buttons/IconButton.ts'
import { Tooltip } from '../floating/Tooltip.ts'

/**
 * A notification's `type`, which picks its color and icon. Post one to the `ToastProvider` above:
 * `$.send(ToastProvider, { _tag: 'RequestedAdd', toast: { id, title, description, type } })`,
 * or from a service with `Toaster`'s `add`.
 */
export type NotificationType = 'error' | 'warning' | 'success' | 'info' | 'neutral'

const typeClass = (
	type: string | undefined,
	classes: { error: string; warning: string; success: string; info: string; neutral: string },
) =>
	type === 'error' || type === 'warning' || type === 'success' || type === 'neutral'
		? classes[type]
		: classes.info

const CopyMessage = UiSchema.TaggedEnum({ ClickedCopy: {}, ClearedCopied: {} })

// The clipboard write starts inside the click, while it still has user activation.
const Copy = Command.make('CopyNotification', { args: { text: Schema.String } }, ({ text }) =>
	Effect.sync(() => void navigator.clipboard.writeText(text)).pipe(
		Effect.andThen(Effect.sleep('2 seconds')),
		Effect.as(CopyMessage.ClearedCopied()),
	),
)

const CopyNotification = Html.component({
	name: 'CopyNotification',
	props: Schema.Struct({ text: Schema.String }),
	model: Schema.Boolean,
	message: CopyMessage,
}).make({
	init: () => false,
	update: {
		ClickedCopy: ($) => $.set(true).run(Copy.make({ text: $.props.text })),
		ClearedCopied: ($) => $.set(false),
	},
	view: (h, copied) =>
		Tooltip(h, {
			text: 'Copy to clipboard',
			trigger: IconButton(h, { label: 'Copy to clipboard', size: 'xs' })
				.on('click', CopyMessage.ClickedCopy())
				.children(copied ? CheckIcon(h) : CopyIcon(h)),
		}),
})

/**
 * The App's notifications in the bottom corner, drawn from the parts of the `ToastProvider` the
 * App's root places.
 */
export const NotificationPanel = <M>(
	h: Html.H<M>,
	toastProvider: Component.Headless.Parts<typeof ToastProvider>,
	{ hasSidebar = false }: { readonly hasSidebar?: boolean },
) =>
	toastProvider
		.viewport(h.div.class('notification-viewport', hasSidebar && 'has-sidebar'))
		.children(
			toastProvider.toasts.map((toast: ToastItem) =>
				toastProvider.root({ element: h.div.class('notification'), toast }).children(
					toastProvider
						.content({
							element: h.div.class(
								'flex w-full gap-2 overflow-hidden rounded-lg border border-solid border-surface-5 bg-bg-raised',
							),
							toast,
						})
						.children(
							h.div.class(
								'w-2',
								typeClass(toast.type, {
									error: 'bg-red',
									warning: 'bg-orange',
									success: 'bg-brand',
									info: 'bg-blue',
									neutral: 'bg-transparent',
								}),
							),
							h.div
								.class(
									'grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 py-2 pl-1 pr-3',
								)
								.children(
									h.div
										.class(
											'flex items-center',
											typeClass(toast.type, {
												error: 'text-red',
												warning: 'text-orange',
												success: 'text-brand',
												info: 'text-blue',
												neutral: 'text-contrast',
											}),
										)
										.children(
											(toast.type === 'warning'
												? IssuesIcon(h)
												: toast.type === 'success'
													? CheckCircleIcon(h)
													: toast.type === 'error'
														? XCircleIcon(h)
														: InfoIcon(h)
											).class('h-6 w-6'),
										),
									toastProvider
										.title({ element: h.div.class('m-0 text-wrap font-bold text-contrast'), toast })
										.children(toast.title ?? ''),
									h.div.class('flex items-center gap-1').children(
										CopyNotification(h, {
											props: {
												text: [toast.title, toast.description].filter(Boolean).join('\n'),
											},
										}),
										Tooltip(h, {
											text: 'Dismiss',
											trigger: toastProvider
												.close({ element: IconButton(h, { label: 'Dismiss', size: 'xs' }), toast })
												.children(XIcon(h)),
										}),
									),
									toast.description !== undefined && [
										h.div,
										toastProvider
											.description({
												element: h.div.class(
													'col-span-2 max-h-[80vh] overflow-y-auto whitespace-pre-wrap text-sm text-primary',
												),
												toast,
											})
											.children(toast.description),
									],
								),
						),
				),
			),
		)
