import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import MaximizeIcon from '@modrinth/assets/icons/maximize.svg?view'
import MinimizeIcon from '@modrinth/assets/icons/minimize.svg?view'
import RestoreIcon from '@modrinth/assets/icons/restore.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { AppWindow } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({
	ChangedMaximized: { maximized: Schema.Boolean },
	ClickedMinimize: {},
	ClickedMaximize: {},
	ClickedClose: {},
})

// What a click does to the window.
class ActOnWindow extends Command.Service<ActOnWindow>()('shell/ActOnWindow', {
	args: { action: Schema.Literals(['minimize', 'toggleMaximize', 'close']) },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			AppWindow.AppWindow,
			(window) =>
				({ action }) =>
					window[action],
		),
	)
}

/** Turns the window's native title bar on or off, as the `nativeDecorations` setting says. */
export class SetDecorations extends Command.Service<SetDecorations>()('shell/SetDecorations', {
	args: { decorations: Schema.Boolean },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			AppWindow.AppWindow,
			(window) =>
				({ decorations }) =>
					window.setDecorations(decorations),
		),
	)
}

/**
 * The room the controls take at the title bar's right: three 2.25rem buttons, two 0.5rem gaps and
 * 0.375rem padding each side. Less lets the controls cover the end of the title bar.
 */
export const WINDOW_CONTROLS_WIDTH = '8.5rem'

const before = "relative before:absolute before:-inset-y-[9px] before:content-['']"

/**
 * Minimize, maximize and close, drawn by the App when the window has no native title bar. The
 * title bar leaves `WINDOW_CONTROLS_WIDTH` for them.
 */
export const WindowControls = Html.component({
	name: 'WindowControls',
	model: Schema.Struct({ maximized: Schema.Boolean }),
	message: Message,
})
	.make({
		init: () => ({ maximized: false }),
		update: {
			ChangedMaximized: ($, { maximized }) => $.evolve({ maximized }),
			ClickedMinimize: ($) => $.run(ActOnWindow.make({ action: 'minimize' })),
			ClickedMaximize: ($) => $.run(ActOnWindow.make({ action: 'toggleMaximize' })),
			ClickedClose: ($) => $.run(ActOnWindow.make({ action: 'close' })),
		},
		// The state now, then again after each resize.
		subscriptions: () => [
			Subscription.make('maximized', null, () =>
				Stream.unwrap(
					Effect.map(AppWindow.AppWindow, (window) =>
						Stream.concat(
							Stream.make(null),
							Stream.filter(window.events, (event) => event._tag === 'Resized'),
						).pipe(
							Stream.mapEffect(() => window.state),
							Stream.map(({ maximized }) => Message.ChangedMaximized({ maximized })),
						),
					),
				),
			),
		],
		view: (h, model) =>
			h.section
				.class(
					'pointer-events-auto fixed right-0 top-0 z-[10001] flex h-12 items-center gap-2 rounded-bl-2xl bg-bg-chrome px-1.5',
				)
				.attr('data-tauri-drag-region-exclude', '')
				.children(
					IconButton(h, { label: 'Minimize window', type: 'quiet' })
						.class(before, 'before:-inset-x-[6px]')
						.on('click', Message.ClickedMinimize())
						.children(MinimizeIcon(h)),
					IconButton(h, { label: 'Toggle maximize window', type: 'quiet' })
						.class(before, 'before:-inset-x-[6px]')
						.on('click', Message.ClickedMaximize())
						.children(model.maximized ? RestoreIcon(h) : MaximizeIcon(h)),
					IconButton(h, { label: 'Close window', type: 'quiet' })
						.class(
							before,
							'before:-left-[6px] before:-right-[9px] hover:!bg-red hover:!text-brand-inverted focus-visible:!bg-red',
						)
						.on('click', Message.ClickedClose())
						.children(XIcon(h)),
				),
	})
	.pipe(Component.provide(ActOnWindow.layer))
