import { ModLoader, type ProjectType } from '@amberite/contracts/engine'
import { InstallCandidates } from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetOrganization,
	GetProject,
	GetTeamMembers,
} from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ListStatus } from '@amberite/ui/components/base/ListStatus'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { InstanceIcon } from '../components/InstanceIcon.ts'
import { InstallProject } from '../content/install.ts'
import { AppRoute } from '../routes.ts'
import { NewInstance, OpenedNewInstance } from '../shell/new-instance.ts'

const messages = defineMessages({
	header: { id: 'instances.content-install.header', defaultMessage: 'Install project' },
	instanceType: { id: 'instances.content-install.instance-type', defaultMessage: 'Instance type' },
	existingTab: {
		id: 'instances.content-install.existing-tab',
		defaultMessage: 'Existing instance',
	},
	newTab: { id: 'instances.content-install.new-tab', defaultMessage: 'New instance' },
	searchPlaceholder: {
		id: 'instances.content-install.search-placeholder',
		defaultMessage: 'Search instance',
	},
	showUnavailable: {
		id: 'instances.content-install.show-unavailable',
		defaultMessage: 'Show unavailable',
	},
	hideUnavailable: {
		id: 'instances.content-install.hide-unavailable',
		defaultMessage: 'Hide unavailable',
	},
	installedBadge: { id: 'instances.content-install.installed-badge', defaultMessage: 'Installed' },
	installButton: { id: 'instances.content-install.install-button', defaultMessage: 'Install' },
	incompatibleTooltip: {
		id: 'instances.content-install.incompatible-tooltip',
		defaultMessage:
			'This instance uses a different loader or game version than this project supports.',
	},
	compatibleCount: {
		id: 'instances.content-install.compatible-count',
		defaultMessage: '{count} compatible {count, plural, one {instance} other {instances}}',
	},
	noInstances: {
		id: 'instances.content-install.no-instances',
		defaultMessage: 'No compatible instances found',
	},
	failed: { id: 'install-modal.failed', defaultMessage: 'Could not install {project}' },
})

/** A project waiting for an instance to go into. `versionId` null installs the newest that fits. */
export const Picking = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.NullOr(Schema.String),
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	targets: Schema.Array(Schema.Struct({ game_version: Schema.String, loader: Schema.String })),
})
export type Picking = typeof Picking.Type

/** What the picker needs of a Modrinth project, to install `versionId` or the newest that fits. */
export const pickingOf = (
	project: {
		readonly id: string
		readonly title: string
		readonly iconUrl?: string | null | undefined
		readonly projectType: string
		readonly gameVersions: ReadonlyArray<string>
		readonly loaders: ReadonlyArray<string>
	},
	versionId: string | null,
): Picking => ({
	projectId: project.id,
	versionId,
	title: project.title,
	iconUrl: project.iconUrl ?? null,
	projectType: project.projectType,
	targets: project.gameVersions.flatMap((game_version) =>
		(project.loaders.length === 0 ? ['vanilla'] : project.loaders).map((loader) => ({
			game_version,
			loader,
		})),
	),
})

/**
 * The loaders a new instance for the project can have, in the old order. Modrinth's `minecraft`
 * and `datapack` need none, so they stand for vanilla; shader loaders have no instance of their own.
 */
const newInstanceLoaders = (picking: Picking) => {
	const named = new Set(
		picking.targets.map(({ loader }) =>
			loader === 'minecraft' || loader === 'datapack' ? 'vanilla' : loader,
		),
	)
	return ModLoader.literals.filter((loader) => named.has(loader))
}

const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E> | undefined) =>
	result !== undefined && AsyncResult.isSuccess(result) ? result.value : undefined

const Tab = Schema.Literals(['existing', 'new'])
type Tab = typeof Tab.Type

const Message = UiSchema.TaggedEnum({
	Searched: { text: Schema.String },
	ToggledUnavailable: {},
	ClickedInstall: { instanceId: Schema.String },
	Finished: {
		projectId: Schema.String,
		instanceId: Schema.String,
		title: Schema.String,
		failure: Schema.NullOr(Schema.String),
	},
	PickedTab: { tab: Tab },
	Hid: {},
	/** A link in it leaves the page, which then never hears that it finished hiding. */
	FollowedLink: {},
	/** It finished hiding, and only then forgets what it showed. */
	AfterHid: {},
})

export const InstallToInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** One install of a project into an instance, as the model lists them. */
const installOf = (projectId: string, instanceId: string) => `${projectId}/${instanceId}`

const engineType = (projectType: string): ProjectType =>
	projectType === 'shader'
		? 'shaderpack'
		: ((['mod', 'datapack', 'resourcepack', 'plugin'] as const).find(
				(type) => type === projectType,
			) ?? 'mod')

/**
 * Asks which of this machine's instances a project goes into, when the page it was found on has
 * none, as the old App's install dialog did. "New instance" hands the project to the creation
 * flow. Open while `picking` is set; the parent clears it on `Closed`. A link opens it with
 * `showProject`, since no page the user was on says which project it is.
 */
export const InstallToInstanceModalNoDeps = Html.component({
	name: 'InstallToInstanceModal',
	props: Schema.Struct({
		picking: Schema.NullOr(Picking),
		showProject: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		closing: Schema.Boolean,
		search: Schema.String,
		hideUnavailable: Schema.Boolean,
		/** Installs started and finished here, by `installOf`; they outlive the dialog. */
		installing: Schema.Array(Schema.String),
		installed: Schema.Array(Schema.String),
	}),
	message: Message,
	events: InstallToInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		candidates: {
			queryMany: InstallCandidates,
			args: ({ props }) =>
				props.picking === null
					? []
					: [
							{
								projectId: props.picking.projectId,
								projectType: engineType(props.picking.projectType),
								targets: props.picking.targets,
							},
						],
		},
		project: {
			queryMany: GetProject,
			args: ({ props }) =>
				props.showProject === true && props.picking !== null
					? [{ id: props.picking.projectId }]
					: [],
		},
		organization: {
			queryMany: GetOrganization,
			args: ({ queries }) => {
				const id = valueOf(queries.project[0]?.result)?.organization
				return id ? [{ id }] : []
			},
		},
		team: {
			queryMany: GetTeamMembers,
			args: ({ queries }) => {
				const project = valueOf(queries.project[0]?.result)
				return project === undefined || project.organization ? [] : [{ id: project.team }]
			},
		},
	},
}).make({
	init: () => ({
		closing: false,
		search: '',
		hideUnavailable: false,
		installing: [],
		installed: [],
	}),
	update: {
		Searched: ($, { text }) => $.evolve({ search: text }),
		ToggledUnavailable: ($) => $.evolve({ hideUnavailable: !$.model.hideUnavailable }),
		ClickedInstall: ($, { instanceId }) => {
			const { picking } = $.props
			if (picking === null) return $.model
			const { projectId } = picking
			return $.evolve({
				installing: (ids) => [...ids, installOf(projectId, instanceId)],
			}).run(
				InstallProject.make({
					where: { _tag: 'Local' },
					instanceId,
					projectId,
					versionId: picking.versionId,
					projectType: picking.projectType,
				}).pipe(
					Command.map((outcome) =>
						Message.Finished({
							projectId,
							instanceId,
							title: picking.title,
							failure: outcome._tag === 'InstallFailed' ? outcome.reason : null,
						}),
					),
				),
			)
		},
		Finished: ($, { projectId, instanceId, title, failure }) => {
			const install = installOf(projectId, instanceId)
			const done = $.evolve({ installing: (ids) => ids.filter((id) => id !== install) })
			return failure === null
				? done.evolve({ installed: (ids) => [...ids, install] })
				: done.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.failed, {
									project: title,
								}),
								text: failure,
								type: 'error',
							},
						}),
					)
		},
		PickedTab: ($, { tab }) => {
			const { picking } = $.props
			if (picking === null || tab === 'existing' || $.model.closing) return $.model
			return $.evolve({ closing: true }).send(
				NewInstance,
				OpenedNewInstance({
					tab: 'custom-setup',
					project: {
						projectId: picking.projectId,
						versionId: picking.versionId,
						title: picking.title,
						iconUrl: picking.iconUrl,
						projectType: picking.projectType,
						loaders: newInstanceLoaders(picking),
						gameVersions: [...new Set(picking.targets.map((target) => target.game_version))],
					},
				}),
			)
		},
		Hid: ($) => $.evolve({ closing: true }),
		FollowedLink: ($) =>
			$.evolve({ search: '', hideUnavailable: false }).emit(InstallToInstanceModalEvents.Closed()),
		AfterHid: ($) =>
			$.model.closing
				? $.evolve({ closing: false, search: '', hideUnavailable: false }).emit(
						InstallToInstanceModalEvents.Closed(),
					)
				: $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { picking } = h.props
		const candidates = h.queries.candidates[0]?.result
		const loaded = valueOf(candidates) ?? []
		const installedHere = (instanceId: string) =>
			picking !== null && model.installed.includes(installOf(picking.projectId, instanceId))
		const installingHere = (instanceId: string) =>
			picking !== null && model.installing.includes(installOf(picking.projectId, instanceId))
		const query = model.search.toLowerCase()
		// Ready to install first, then installed, then incompatible, each by name.
		const rank = (candidate: (typeof loaded)[number]) =>
			!candidate.compatible ? 2 : candidate.installed || installedHere(candidate.id) ? 1 : 0
		const shown = loaded
			.filter(
				(candidate) =>
					!model.hideUnavailable ||
					(candidate.compatible && !candidate.installed && !installedHere(candidate.id)),
			)
			.filter((candidate) => query === '' || candidate.name.toLowerCase().includes(query))
			.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
		const compatible = loaded.filter((candidate) => candidate.compatible).length
		const incompatibleTip = intl.formatMessage(messages.incompatibleTooltip)
		const unavailableLabel = intl.formatMessage(
			model.hideUnavailable ? messages.showUnavailable : messages.hideUnavailable,
		)
		const row = (candidate: (typeof loaded)[number]) => {
			const installed = candidate.installed || installedHere(candidate.id)
			return h.div
				.key(candidate.id)
				.class(
					'flex items-center justify-between px-6 py-1.5',
					installed ? 'opacity-60' : 'hover:bg-surface-3',
				)
				.children(
					Tooltip(h, {
						key: `name:${candidate.id}`,
						text: candidate.compatible ? undefined : incompatibleTip,
						trigger: h.a
							.attr('href', AppRoute.InstanceContent.href({ params: { id: candidate.id } }))
							.class('flex min-w-0 items-center gap-2.5 overflow-hidden text-left')
							.on('click', Message.FollowedLink())
							.children(
								InstanceIcon(h, {
									key: `icon:${candidate.id}`,
									props: {
										instanceId: candidate.id,
										name: candidate.name,
										iconPath: candidate.icon_path,
										size: '2rem',
									},
								}),
								h.span
									.class('truncate font-semibold text-contrast hover:underline')
									.children(candidate.name),
							),
					}),
					installed
						? Button(h, { disabled: true }).children(
								CheckIcon(h),
								intl.formatMessage(messages.installedBadge),
							)
						: Tooltip(h, {
								key: `install:${candidate.id}`,
								text: candidate.compatible ? undefined : incompatibleTip,
								trigger: Button(h, {
									type: candidate.compatible ? 'base' : 'outlined',
									disabled: installingHere(candidate.id),
								})
									.class(
										!candidate.compatible &&
											'!text-orange [&>svg]:!text-orange !shadow-[inset_0_0_0_1px_var(--color-orange)]',
									)
									.on('click', Message.ClickedInstall({ instanceId: candidate.id }))
									.children(
										!candidate.compatible && TriangleAlertIcon(h),
										intl.formatMessage(
											installingHere(candidate.id)
												? commonMessages.installingLabel
												: messages.installButton,
										),
									),
							}),
				)
		}

		const organization = valueOf(h.queries.organization[0]?.result)
		const lead = valueOf(h.queries.team[0]?.result)?.find((member) => member.isOwner === true)?.user
		const owner = organization
			? {
					name: organization.name,
					iconUrl: organization.iconUrl,
					href: `https://modrinth.com/organization/${organization.slug}`,
					circle: false,
				}
			: lead && {
					name: lead.username,
					iconUrl: lead.avatarUrl,
					href: AppRoute.User.href({ params: { user: lead.username } }),
					circle: true,
				}
		const projectInfo = ({ projectId, title, iconUrl }: Picking) => {
			const href = AppRoute.Description.href({ params: { id: projectId } })
			return h.div
				.class('mx-6 mt-6 flex items-center gap-2.5 rounded-[20px] bg-surface-2 p-3')
				.children(
					h.a
						.attr('href', href)
						.class('shrink-0')
						.on('click', Message.FollowedLink())
						.children(
							h.div
								.class('size-14 shrink-0 overflow-hidden rounded-2xl border border-surface-5')
								.children(
									iconUrl !== null &&
										Avatar(h, {
											key: 'project-icon',
											props: { src: iconUrl, alt: title, size: '100%', noShadow: true },
										}),
								),
						),
					h.div.class('flex flex-col gap-1').children(
						h.a
							.attr('href', href)
							.class('font-semibold text-contrast hover:underline')
							.on('click', Message.FollowedLink())
							.children(title),
						owner !== undefined &&
							h.div.class('flex items-center gap-2 text-sm text-secondary').children(
								h.a
									.attr('href', owner.href)
									.class('flex items-center gap-1.5 text-inherit no-underline hover:underline')
									.on('click', Message.FollowedLink())
									.children(
										Avatar(h, {
											key: 'owner-icon',
											props: {
												src: owner.iconUrl ?? null,
												alt: owner.name,
												size: '1.25rem',
												circle: owner.circle,
												noShadow: true,
											},
										}),
										h.span.class('font-medium').children(owner.name),
									),
							),
					),
				)
		}

		const tabs: ReadonlyArray<Tab> =
			picking !== null && newInstanceLoaders(picking).length > 0 ? Tab.literals : ['existing']

		return NewModal(h, {
			props: {
				open: picking !== null && !model.closing,
				header: intl.formatMessage(messages.header),
				noPadding: true,
				scrollable: true,
				maxWidth: '560px',
				width: '560px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: [
					h.props.showProject === true && picking !== null && projectInfo(picking),
					h.div.class('flex flex-col gap-2.5 p-6').children(
						h.span
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.instanceType)),
						SegmentedControl(h, {
							label: intl.formatMessage(messages.instanceType),
							items: tabs.map((tab) => ({
								value: tab,
								label: intl.formatMessage(
									tab === 'existing' ? messages.existingTab : messages.newTab,
								),
							})),
							// "New instance" hands over to the creation flow, so this one stays picked.
							value: 'existing',
							onSelect: (tab) => Message.PickedTab({ tab }),
						}),
					),
					h.div.class('h-px bg-divider'),
					h.div.class('flex h-[400px] flex-col gap-3 overflow-y-auto bg-surface-2 py-4').children(
						h.div.class('flex items-start gap-3 px-6').children(
							Input(h, {
								key: 'search',
								value: model.search,
								icon: SearchIcon,
								placeholder: intl.formatMessage(messages.searchPlaceholder),
								wrapperClass: 'flex-1',
								onInput: (value) => Message.Searched({ text: String(value ?? '') }),
							}),
							Tooltip(h, {
								key: 'unavailable',
								text: unavailableLabel,
								trigger: IconButton(h, { label: unavailableLabel, type: 'outlined' })
									.on('click', Message.ToggledUnavailable())
									.children(model.hideUnavailable ? EyeOffIcon(h) : EyeIcon(h)),
							}),
						),
						candidates === undefined || AsyncResult.isInitial(candidates)
							? ListStatus(h, { loading: true })
							: AsyncResult.isFailure(candidates)
								? h.p.class('m-0 px-6 text-red').children(causeMessage(candidates.cause))
								: shown.length === 0
									? ListStatus(h, { empty: intl.formatMessage(messages.noInstances) })
									: h.div.class('flex flex-col gap-1').children(shown.map(row)),
					),
				],
				actions: h.div
					.class('flex items-center justify-between px-4 pb-1 pt-5')
					.children(
						h.div
							.class('flex items-center gap-1.5')
							.children(
								BoxIcon(h).class('size-5'),
								h.span.children(
									intl.formatMessage(messages.compatibleCount, { count: compatible }),
								),
							),
						Button(h, { type: 'outlined' })
							.on('click', Message.Hid())
							.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
					),
			},
		})
	},
})

export const InstallToInstanceModal = InstallToInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstallCandidates.layer,
			InstallProject.layer,
			GetProject.layer,
			GetOrganization.layer,
			GetTeamMembers.layer,
		),
	),
)
