import { SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import type { SearchHit } from '@amberite/contracts/modrinth'
import { ProjectCombobox } from '@amberite/ui/components/project/ProjectCombobox'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { anyOf, ENVIRONMENTS } from '../browse/BrowseFilters.ts'
import { projectLoaders } from '../playing/newInstance.ts'
import { PickedProject } from '../shell/new-instance.ts'
import { couldNotSetUp, PrepareServerProject, serverLoadersFor } from './serverProject.ts'

const messages = defineMessages({
	knownProject: {
		id: 'creation-flow.modal.project.known-project.prompt',
		defaultMessage: 'Already know what you want to play?',
	},
	search: {
		id: 'creation-flow.modal.project.search.placeholder',
		defaultMessage: 'Search mods, modpacks, and more...',
	},
	installModpack: {
		id: 'creation-flow.modal.project.search.install-modpack',
		defaultMessage: 'Install modpack',
	},
	createInstance: {
		id: 'creation-flow.modal.project.search.create-instance',
		defaultMessage: 'Create instance',
	},
})

const INSTANCE_TYPES = ['mod', 'modpack', 'resourcepack', 'shader', 'datapack'] as const

const INSTANCE_FILTERS = [anyOf('project_types', INSTANCE_TYPES)]

/** The project types a server can be set up with. */
export const SERVER_SETUP_TYPES = ['modpack', 'mod', 'plugin', 'datapack'] as const

/** Finds only what runs on a server. */
const RUNS_ON_SERVER = anyOf('environment', ENVIRONMENTS.anyServer)

const SERVER_FILTERS = [anyOf('project_types', SERVER_SETUP_TYPES), RUNS_ON_SERVER]

/** Leaves out its version, which waits for the loader and game version it goes on. */
const pickedFrom = (
	hit: SearchHit,
	projectType: string,
	loaders: PickedProject['loaders'],
): PickedProject => ({
	projectId: hit.projectId,
	versionId: null,
	title: hit.title,
	iconUrl: hit.iconUrl ?? null,
	owner: hit.organization ?? hit.author,
	projectType,
	loaders,
	gameVersions: hit.projectLoaderFields?.gameVersions ?? [],
})

/**
 * A search result as what a server is set up with. Only a modpack names its version;
 * `PrepareServerProject` settles it for the rest.
 */
export const serverProjectOf = (hit: SearchHit, projectType: string): PickedProject => ({
	...pickedFrom(hit, projectType, serverLoadersFor(projectType, hit.loaders)),
	versionId: projectType === 'modpack' ? (hit.versionId ?? null) : null,
})

/** What Modrinth names as the loader of a project that runs on Minecraft itself. */
const NEEDS_NO_LOADER = ['minecraft', 'datapack']

const projectOf = (hit: SearchHit, server: boolean) =>
	server
		? serverProjectOf(
				hit,
				['modpack', 'plugin', 'datapack', 'mod'].find((type) => hit.projectTypes.includes(type)) ??
					'mod',
			)
		: pickedFrom(
				hit,
				INSTANCE_TYPES.find((type) => hit.projectTypes.includes(type)) ?? 'mod',
				projectLoaders.filter(
					(loader) =>
						hit.loaders.includes(loader) ||
						(loader === 'vanilla' && NEEDS_NO_LOADER.some((each) => hit.loaders.includes(each))),
				),
			)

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
	Prepared: { project: PickedProject },
	NotPrepared: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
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
				model.open && model.query !== ''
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
				text.trim() === ''
					? $.evolve({ text, query: '' })
					: $.evolve({ text, open: true }).run(
							ProjectSearchDebounce.make({ text }).pipe(
								Command.map(() => Message.Settled({ text })),
							),
						),
			Settled: ($, { text }) =>
				text === $.model.text ? $.evolve({ query: text.trim() }) : $.model,
			Picked: ($, { id }) => {
				const hit = AsyncResult.isSuccess($.queries.matches)
					? $.queries.matches.value.hits.find(({ projectId }) => projectId === id)
					: undefined
				if (hit === undefined) return $.model
				const project = projectOf(hit, $.props.server)
				const closed = $.set({ open: false, text: '', query: '' })
				return $.props.server && project.projectType !== 'modpack'
					? closed.run(PrepareServerProject.make({ project, channel: 'alpha' }))
					: closed.emit(ProjectSearchEvents.Picked({ project }))
			},
			Prepared: ($, { project }) => $.emit(ProjectSearchEvents.Picked({ project })),
			NotPrepared: ($, failure) => $.send(Notifications, couldNotSetUp($.reads.intl, failure)),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { server } = h.props
			const { matches } = h.queries
			const hits =
				model.text.trim() === '' || AsyncResult.isFailure(matches)
					? []
					: AsyncResult.isSuccess(matches)
						? matches.value.hits
						: undefined
			return h.div.class('flex flex-col gap-4').children(
				h.span.class('font-semibold text-contrast').children(t(messages.knownProject)),
				ProjectCombobox(h, {
					key: 'project',
					open: model.open && model.text !== '',
					value: model.text,
					results: hits?.map(({ projectId, title, iconUrl }) => ({
						id: projectId,
						title,
						iconUrl,
					})),
					placeholder: t(messages.search),
					loadingLabel: t(commonMessages.loadingLabel),
					noResultsLabel: t(commonMessages.noResultsFoundLabel),
					onInput: (text) => Message.Typed({ text }),
					onOpenChange: (open) => Message.ChangedOpen({ open }),
					onPick: (id) => Message.Picked({ id }),
					autofocus: true,
					hint: (id) => {
						const hit = hits?.find(({ projectId }) => projectId === id)
						return hit !== undefined && projectOf(hit, server).projectType === 'modpack'
							? [t(messages.installModpack), DownloadIcon(h)]
							: [
									t(server ? commonMessages.continueButton : messages.createInstance),
									RightArrowIcon(h),
								]
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(SearchProjects.layer, ProjectSearchDebounce.layer, PrepareServerProject.layer),
		),
	)
