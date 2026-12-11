import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { GhostBlock } from '@amberite/effect-ui/components/base/GhostBlock'
import { GetAuth } from '@amberite/effect-ui/providers/auth'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChooseCoreModal } from '../cores/choose-core-modal.ts'
import { ListCores } from '../cores/use-cores.ts'
import {
	coreOffline,
	ListServers,
	NO_CORE_SOCKETS,
	RetryCoreServers,
	WatchCores,
} from './linked-servers.ts'

const Message = UiSchema.TaggedEnum({
	WaitedForAnswer: {},
	ClickedNewServer: {},
	PickedCore: {},
	ClickedAddCore: {},
	ClickedRetry: {},
	ClickedCoreSettings: {},
})

// The list is checked in the background, so the answer is normally already here. Ghost rows only
// cover a cold start that has not answered within a moment.
const WaitForAnswer = Command.make('WaitForAnswer', {}, () =>
	Effect.sleep('300 millis').pipe(Effect.as(Message.WaitedForAnswer())),
)

const RetryCores = Command.make('RetryCores', {}, () =>
	ListCores.invalidate().pipe(Effect.as(Component.noop)),
)

const REVEAL =
	'transition-opacity duration-150 motion-reduce:transition-none [@starting-style]:opacity-0'

/** The account's servers on its Cores, or what stands in the way of listing them. */
export const CoreServers = Html.component({
	name: 'CoreServers',
	model: Schema.Struct({
		waitedForAnswer: Schema.Boolean,
		// Ghost rows were shown, so the answer fades in over them.
		hadGhosts: Schema.Boolean,
		// The ChooseCoreModal is finding the Core a new server goes on.
		picking: Schema.Boolean,
	}),
	message: Message,
	queries: {
		auth: { query: GetAuth, args: () => ({}) },
		cores: { query: ListCores, args: () => ({}) },
		servers: { query: ListServers, args: () => ({}) },
		sockets: { query: WatchCores, args: () => ({}) },
	},
}).make({
	init: ($) =>
		$.set({ waitedForAnswer: false, hadGhosts: false, picking: false }).run(WaitForAnswer.make({})),
	update: {
		WaitedForAnswer: ($) =>
			$.evolve({
				waitedForAnswer: true,
				hadGhosts: Option.isNone(AsyncResult.value($.queries.servers)),
			}),
		ClickedNewServer: ($) => $.evolve({ picking: true }),
		// PORT: packages/ui CreationFlowModal, shown for the picked Core.
		PickedCore: ($) => $.evolve({ picking: false }),
		// PORT: features/cores/use-cores.ts `openAddCore`, from the App root.
		ClickedAddCore: ($) => $.model,
		ClickedRetry: ($) =>
			$.run(
				AsyncResult.isFailure($.queries.cores) && Option.isNone(AsyncResult.value($.queries.cores))
					? RetryCores.make({})
					: RetryCoreServers.make({
							coreIds: Option.getOrElse(AsyncResult.value($.queries.cores), () => []).map(
								(core) => core.id,
							),
						}),
			),
		// PORT: features/settings/settings-actions.ts `openCores`, from the App root.
		ClickedCoreSettings: ($) => $.model,
	},
	view: (h, model) => {
		const auth = Option.getOrUndefined(AsyncResult.value(h.queries.auth))
		const cores = Option.getOrUndefined(AsyncResult.value(h.queries.cores))
		const data = Option.getOrUndefined(AsyncResult.value(h.queries.servers))
		// Only once the account's Cores are known, so a slow or failed lookup never asks for a Core.
		const needsCore = AsyncResult.isSuccess(h.queries.cores) && cores?.length === 0
		const allServers = data?.servers ?? []
		const reveal = model.hadGhosts && REVEAL
		// Never show the raw error. Either the account's Cores could not be looked up, or the Core
		// itself could not be used.
		const problem =
			!cores && AsyncResult.isFailure(h.queries.cores)
				? {
						type: 'error' as const,
						heading: 'Could not load your Cores',
						description: 'Check your connection, then try again.',
						retrying: h.queries.cores.waiting,
					}
				: coreOffline(Option.getOrElse(AsyncResult.value(h.queries.sockets), () => NO_CORE_SOCKETS))
					? {
							type: 'no-connection' as const,
							heading: "Can't reach your Core",
							description:
								"Check that your Core is running and that you're online, then try again.",
							retrying: h.queries.servers.waiting,
						}
					: undefined
		// Keyed like the old template's `v-if` branches, so one state never patches into the next.
		const centered = (branch: string) =>
			h.div.key(branch).class('flex min-h-[60vh] grow items-center justify-center')

		return h.div
			.attr('data-pyro-server-list-root', '')
			.class('relative mx-auto flex h-full w-full flex-col p-6')
			.children(
				// PORT: the list header (Input, search) with packages/ui ServerListing, for a list.
				!auth?.session_token
					? // PORT: features/cores/account-required.vue
						centered('signed-out')
					: needsCore
						? centered('needs-core').children(
								EmptyState(h, {
									type: 'empty',
									heading: 'Add a Core to host servers',
									description: 'A Core runs your servers on a computer you control.',
									actions: [
										Button(h, { type: 'colored', color: 'brand', size: 'lg' })
											.on('click', Message.ClickedAddCore())
											.children(LinkIcon(h), ' Add Core '),
									],
								}),
							)
						: problem
							? centered('problem').children(
									EmptyState(h, {
										type: problem.type,
										heading: problem.heading,
										description: problem.description,
										actions: [
											Button(h, { disabled: problem.retrying })
												.on('click', Message.ClickedRetry())
												.children(UpdatedIcon(h), ' Try again '),
											Button(h)
												.on('click', Message.ClickedCoreSettings())
												.children(SettingsIcon(h), ' Core settings'),
										],
									}),
								)
							: !data && model.waitedForAnswer
								? h.div
										.key('loading')
										.class('flex flex-col gap-3')
										.attr('aria-busy', 'true')
										.children(
											[1, 2, 3].map((row) =>
												h.div
													.key(String(row))
													.class(
														'flex items-center gap-4 rounded-2xl border border-solid border-surface-4 bg-bg-raised p-4',
													)
													.children(
														GhostBlock(h).class('size-16 shrink-0 !rounded-xl'),
														h.div
															.class('flex flex-col gap-2.5')
															.children(
																GhostBlock(h).class('h-5 w-48'),
																GhostBlock(h).class('h-4 w-72'),
															),
													),
											),
										)
								: data && allServers.length === 0
									? centered('empty')
											.class(reveal)
											.children(
												EmptyState(h, {
													type: 'empty',
													heading: 'No servers yet',
													description: 'Create a server on your Core and play with your friends.',
													actions: [
														Button(h, { type: 'colored', color: 'brand', size: 'lg' })
															.on('click', Message.ClickedNewServer())
															.children(PlusIcon(h), ' New server '),
													],
												}),
											)
									: // PORT: packages/ui ServerListing rows and the no-search-result state.
										data && h.div.key('list').class('flex flex-col gap-3').class(reveal),
				ChooseCoreModal(h, {
					props: { picking: model.picking },
					onEmit: { Picked: () => Message.PickedCore() },
				}),
				// PORT: packages/ui CreationFlowModal, whose closed NewModal leaves this anchor.
				h.span.attr('hidden', ''),
			)
	},
})
