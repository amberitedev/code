import { SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import type { SearchHit } from '@amberite/contracts/modrinth'
import { ProjectCombobox } from '@amberite/ui/components/project/ProjectCombobox'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { anyOf } from '../browse/BrowseFilters.ts'
import { newInstanceLoaders, serverLoaders } from '../playing/newInstance.ts'
import { PickedProject } from '../shell/new-instance.ts'

const messages = defineMessages({
	knownProject: {
		id: 'creation-flow.modal.project.known-project.prompt',
		defaultMessage: 'Already know what you want to play?',
	},
	search: {
		id: 'creation-flow.modal.project.search.placeholder',
		defaultMessage: 'Search mods, modpacks, and more...',
	},
	noResults: {
		id: 'creation-flow.modal.project.search.no-results',
		defaultMessage: 'No results found',
	},
})

const INSTANCE_FILTERS = [
	anyOf('project_types', ['mod', 'modpack', 'resourcepack', 'shader', 'datapack']),
]

const SERVER_FILTERS = [
	anyOf('project_types', ['modpack', 'mod', 'plugin', 'datapack']),
	anyOf('environment', [
		'client_and_server',
		'server_only',
		'server_only_client_optional',
		'dedicated_server_only',
		'client_or_server',
		'client_or_server_prefers_both',
		'client_only_server_optional',
	]),
]

const PLUGIN_LOADERS = ['paper', 'purpur', 'spigot', 'bukkit']

/** The loaders of a server that the project runs on. A data pack needs none. */
export const serverLoadersFor = (projectType: string, loaders: ReadonlyArray<string>) =>
	serverLoaders.filter((loader) =>
		projectType === 'datapack'
			? loader === 'vanilla'
			: loaders.includes(loader) ||
				(loader === 'paper' && PLUGIN_LOADERS.some((each) => loaders.includes(each))),
	)

const projectOf = (hit: SearchHit, server: boolean): PickedProject => {
	const projectType = server
		? (['modpack', 'plugin', 'datapack', 'mod'].find((type) => hit.projectTypes.includes(type)) ??
			'mod')
		: (hit.projectTypes[0] ?? 'mod')
	return {
		projectId: hit.projectId,
		versionId: hit.versionId ?? null,
		title: hit.title,
		iconUrl: hit.iconUrl ?? null,
		projectType,
		loaders: server
			? serverLoadersFor(projectType, hit.loaders)
			: newInstanceLoaders.filter((loader) => loader !== 'vanilla' && hit.loaders.includes(loader)),
		gameVersions: hit.projectLoaderFields?.gameVersions ?? [],
	}
}

/** Waits for typing to pause; a newer keystroke cancels the wait. */
class ProjectSearchDebounce extends Command.Service<ProjectSearchDebounce>()(
	'creation/ProjectSearchDebounce',
	{ args: { text: Schema.String }, mode: 'switch' },
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.sleep('250 millis')))
}

const Message = UiSchema.TaggedEnum({
	ChangedOpen: { open: Schema.Boolean },
	Typed: { text: Schema.String },
	Settled: { text: Schema.String },
	Picked: { id: Schema.String },
})

const ProjectSearchEvents = UiSchema.TaggedEnum({
	Picked: { project: PickedProject },
})

/**
 * "Already know what you want to play?", the search a new instance and a new server start with.
 * With `server` it finds only what runs on one.
 */
export const ProjectSearch = Html.component({
	name: 'ProjectSearch',
	props: Schema.Struct({ server: Schema.Boolean }),
	model: Schema.Struct({ open: Schema.Boolean, text: Schema.String, query: Schema.String }),
	message: Message,
	events: ProjectSearchEvents,
	reads: { intl: I18n },
	queries: {
		matches: {
			query: SearchProjects,
			args: ({ model, props }) =>
				model.open
					? {
							query: model.query,
							index: 'relevance' as const,
							offset: 0,
							limit: 10,
							filters: props.server ? SERVER_FILTERS : INSTANCE_FILTERS,
						}
					: undefined,
		},
	},
})
	.make({
		init: () => ({ open: false, text: '', query: '' }),
		update: {
			ChangedOpen: ($, { open }) => $.evolve({ open }),
			Typed: ($, { text }) =>
				text === ''
					? $.evolve({ text: '', query: '' })
					: $.evolve({ text }).run(
							ProjectSearchDebounce.make({ text }).pipe(
								Command.map(() => Message.Settled({ text })),
							),
						),
			Settled: ($, { text }) => (text === $.model.text ? $.evolve({ query: text }) : $.model),
			Picked: ($, { id }) => {
				const hit = AsyncResult.isSuccess($.queries.matches)
					? $.queries.matches.value.hits.find(({ projectId }) => projectId === id)
					: undefined
				return hit === undefined
					? $.model
					: $.set({ open: false, text: '', query: '' }).emit(
							ProjectSearchEvents.Picked({ project: projectOf(hit, $.props.server) }),
						)
			},
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			return h.div.class('flex flex-col gap-4').children(
				h.span.class('font-semibold text-contrast').children(t(messages.knownProject)),
				ProjectCombobox(h, {
					key: 'project',
					open: model.open,
					value: model.text,
					results: AsyncResult.isSuccess(h.queries.matches)
						? h.queries.matches.value.hits.map(({ projectId, title, iconUrl }) => ({
								id: projectId,
								title,
								iconUrl,
							}))
						: undefined,
					placeholder: t(messages.search),
					loadingLabel: t(commonMessages.loadingLabel),
					noResultsLabel: t(messages.noResults),
					onInput: (text) => Message.Typed({ text }),
					onOpenChange: (open) => Message.ChangedOpen({ open }),
					onPick: (id) => Message.Picked({ id }),
					autofocus: true,
				}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(SearchProjects.layer, ProjectSearchDebounce.layer)))
