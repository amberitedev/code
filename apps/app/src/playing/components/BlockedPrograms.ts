import { Desktop } from '@amberite/client-runtime/desktop'
import { type BlockedReason, BlockedProgram } from '@amberite/contracts/host'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Query } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	title: {
		id: 'instance.settings.tabs.sandbox.blocked.title',
		defaultMessage: 'Blocked programs',
	},
	description: {
		id: 'instance.settings.tabs.sandbox.blocked.description',
		defaultMessage:
			'Programs on this computer that mods tried to connect to since this instance last started in the sandbox. Blocked files and folders aren’t listed here.',
	},
	none: {
		id: 'instance.settings.tabs.sandbox.blocked.none',
		defaultMessage: 'No connections to programs were blocked.',
	},
	unknownProgram: {
		id: 'instance.settings.tabs.sandbox.blocked.unknown-program',
		defaultMessage: 'Unknown program',
	},
	networkOff: {
		id: 'instance.settings.tabs.sandbox.blocked.reason.network-off',
		defaultMessage: 'Turn on “Access network” to allow it',
	},
	neverAllowed: {
		id: 'instance.settings.tabs.sandbox.blocked.reason.never-allowed',
		defaultMessage: 'Always blocked for your safety',
	},
})

const reasons = {
	networkOff: messages.networkOff,
	neverAllowed: messages.neverAllowed,
} as const satisfies Record<BlockedReason, unknown>

/** What the sandbox refused the instance, or `null` when nobody looked. */
class GetBlockedPrograms extends Query.Service<GetBlockedPrograms>()('playing/GetBlockedPrograms', {
	args: { instanceId: Schema.String },
	success: Schema.NullOr(Schema.Array(BlockedProgram)),
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ instanceId }) =>
					desktop.GetBlockedPrograms({ instanceId }).pipe(
						Effect.tapCause((cause) =>
							Effect.logWarning('Could not read what the sandbox blocked', cause),
						),
						Effect.catchCause(() => Effect.succeed(null)),
					),
		),
	)
}

/** What the sandbox refused an instance, so a person can see why a mod doesn't work. */
export const BlockedProgramsNoDeps = Html.component({
	name: 'BlockedPrograms',
	props: Schema.Struct({ instanceId: Schema.String }),
	reads: { intl: I18n },
	queries: {
		blocked: { query: GetBlockedPrograms, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const blocked = AsyncResult.getOrElse(h.queries.blocked, () => null)
		if (blocked === null) return h.div.class('hidden')
		return h.section
			.class('flex flex-col gap-2.5 border-0 border-t border-solid border-surface-5 pt-6')
			.children(
				h.div
					.class('flex min-w-0 flex-col gap-1')
					.children(
						h.h2.class('m-0 text-xl font-semibold text-contrast').children(t(messages.title)),
						h.p.class('m-0').children(t(messages.description)),
					),
				blocked.length === 0
					? h.p.class('m-0 text-secondary').children(t(messages.none))
					: h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
							...blocked.map(({ address, name, reason }) =>
								h.li
									.key(`${address} ${name ?? ''}`)
									.class(
										'card-surface flex items-center justify-between gap-4 rounded-xl border-surface-5 p-3 shadow-none',
									)
									.children(
										h.div
											.class('flex min-w-0 flex-col')
											.children(
												h.span
													.class('truncate font-semibold text-contrast')
													.children(name ?? t(messages.unknownProgram)),
												h.span.class('truncate text-sm text-secondary').children(address),
											),
										h.span.class('shrink-0 text-sm text-secondary').children(t(reasons[reason])),
									),
							),
						),
			)
	},
})

export const BlockedPrograms = BlockedProgramsNoDeps.pipe(
	Component.provide(GetBlockedPrograms.layer),
)
