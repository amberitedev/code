import {
	GetOrganization,
	GetProject,
	GetTeamMembers,
	GetVersion,
} from '@amberite/client-runtime/queries/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { PickedProject } from '../shell/new-instance.ts'

/** Who the project belongs to, and its type and version with those. */
const ProjectFacts = Html.component({
	name: 'PickedProjectFacts',
	props: Schema.Struct({
		projectId: Schema.String,
		projectType: Schema.NullOr(Schema.String),
		/** Shown until Modrinth answers with the owner. */
		owner: Schema.optional(Schema.String),
		versionId: Schema.NullOr(Schema.String),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
	queries: {
		project: { query: GetProject, args: ({ props }) => ({ id: props.projectId }) },
		organization: {
			query: GetOrganization,
			args: ({ queries: { project } }) =>
				AsyncResult.isSuccess(project) && project.value.organization
					? { id: project.value.organization }
					: undefined,
		},
		team: {
			query: GetTeamMembers,
			args: ({ queries: { project } }) =>
				AsyncResult.isSuccess(project) && !project.value.organization
					? { id: project.value.team }
					: undefined,
		},
		version: {
			query: GetVersion,
			args: ({ props: { versionId } }) => (versionId === null ? undefined : { id: versionId }),
		},
	},
})
	.make({
		init: () => null,
		update: {},
		view: (h) => {
			const { projectType, owner } = h.props
			const { organization, team, version } = h.queries
			const group = AsyncResult.getOrElse(organization, () => null)
			const user = AsyncResult.getOrElse(team, () => []).find(({ isOwner }) => isOwner)?.user
			const name = group?.name ?? user?.username ?? owner
			const divider = () => BulletDivider(h).class('!mx-0 shrink-0')
			return h.div.class('flex min-w-0 items-center gap-1.5 text-sm text-secondary').children(
				name !== undefined && [
					h.div.class('flex min-w-0 items-center gap-1.5').children(
						Avatar(h, {
							key: 'owner',
							props: {
								src: group?.iconUrl ?? user?.avatarUrl ?? null,
								alt: name,
								size: '1.25rem',
								circle: group === null,
								noShadow: true,
							},
						}),
						h.span.class('truncate font-medium').children(name),
					),
				],
				projectType !== null && [
					name !== undefined && divider(),
					h.span
						.class('shrink-0 whitespace-nowrap')
						.children(
							h.reads.intl.formatMessage(getProjectTypeTitleMessage(projectType), { count: 1 }),
						),
				],
				AsyncResult.isSuccess(version) && [
					divider(),
					h.span.class('truncate').children(version.value.versionNumber),
				],
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				GetProject.layer,
				GetOrganization.layer,
				GetTeamMembers.layer,
				GetVersion.layer,
			),
		),
	)

/**
 * The project a custom setup starts from, above its loader and game version. A server's setup is
 * for one `version`, so it names it and the project's type.
 */
export const PickedProjectCard = <M>(
	h: Html.H<M>,
	{
		project,
		version = false,
	}: { readonly intl: VIntl; readonly project: PickedProject; readonly version?: boolean },
) =>
	h.div.class('flex items-center gap-2.5 rounded-[20px] bg-surface-2 p-3').children(
		h.div
			.class('size-14 shrink-0 overflow-hidden rounded-2xl border border-solid border-surface-5')
			.children(
				project.iconUrl !== null &&
					Avatar(h, {
						props: {
							src: project.iconUrl,
							alt: project.title,
							size: '100%',
							noShadow: true,
							class: '!rounded-2xl',
						},
					}),
			),
		h.div.class('flex min-w-0 flex-col gap-1').children(
			h.span.class('truncate font-semibold text-contrast').children(project.title),
			ProjectFacts(h, {
				key: 'facts',
				props: {
					projectId: project.projectId,
					projectType: version ? project.projectType : null,
					owner: project.owner,
					versionId: version ? project.versionId : null,
				},
			}),
		),
	)
