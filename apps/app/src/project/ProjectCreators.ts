import { Organization, TeamMember } from '@amberite/contracts/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { ProjectSidebarCreators } from '@amberite/ui/components/project/ProjectSidebar'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import OrganizationIcon from '@modrinth/assets/icons/organization.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'
import { PreviewCard } from 'effect/ui/kit'

import { AppRoute } from '../routes.ts'

const messages = defineMessages({
	profile: { id: 'friends.profile-card.label', defaultMessage: "{username}'s profile" },
	joined: { id: 'project.creators.card.joined', defaultMessage: 'Joined Modrinth {date}' },
	viewProfile: { id: 'friends.action.view-profile', defaultMessage: 'View profile' },
	organization: { id: 'project.creators.card.organization', defaultMessage: 'Organization' },
	organizationCard: {
		id: 'project.creators.card.organization-label',
		defaultMessage: '{name} organization',
	},
	viewOrganization: {
		id: 'project.creators.card.view-organization',
		defaultMessage: 'View organization',
	},
})

const TRIGGER_PREFIX = 'creator-'
const OPEN_DELAY = 400
const CLOSE_DELAY = 200

const Message = UiSchema.TaggedEnum({
	OpenedCard: { triggerId: Schema.String },
	ClosedCard: {},
})
type Message = typeof Message.Type

const orgLink = (slug: string) => `https://modrinth.com/organization/${slug}`
const userLink = (username: string) => AppRoute.User.href({ params: { user: username } })

/** The project's creators, each with a card that shows while the pointer rests on them. */
export const ProjectCreators = Html.component({
	name: 'ProjectCreators',
	props: Schema.Struct({
		members: Schema.Array(TeamMember),
		organization: Schema.NullOr(Organization),
	}),
	model: Schema.Struct({ card: Schema.NullOr(Schema.String), open: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ card: null, open: false }),
	update: {
		OpenedCard: ($, { triggerId }) => $.evolve({ card: triggerId, open: true }),
		ClosedCard: ($) => $.evolve({ open: false }),
	},
	subscriptions: ({ model }) =>
		model.open
			? [HtmlSubscription.onWindow('scroll', Message.ClosedCard(), { capture: true })]
			: [],
	view: (h, { card, open }) => {
		const intl = h.reads.intl
		const { members, organization } = h.props
		const member = members.find(({ user }) => `${TRIGGER_PREFIX}${user.id}` === card)
		const content =
			member !== undefined
				? memberCard(h, intl, member)
				: organization !== null && `${TRIGGER_PREFIX}${organization.id}` === card
					? organizationCard(h, intl, organization)
					: undefined
		return PreviewCard(h, {
			props: {
				open: open && content !== undefined,
				triggerId: card,
				side: 'left',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				// Opens for the pointer only: Tab cannot reach into it.
				RequestedOpen: ({ triggerId, reason }) =>
					triggerId === null || reason !== 'trigger-hover'
						? undefined
						: Message.OpenedCard({ triggerId }),
				RequestedClose: () => Message.ClosedCard(),
				Settled: () => undefined,
			},
			view: (preview) =>
				h.div.children(
					ProjectSidebarCreators(h, {
						intl,
						members,
						organization,
						orgLink,
						userLink,
						carded: (link, id) =>
							preview.trigger({
								element: link.attr('id', `${TRIGGER_PREFIX}${id}`),
								delay: open ? 0 : OPEN_DELAY,
								closeDelay: CLOSE_DELAY,
							}),
					}),
					content !== undefined &&
						preview
							.portal(h.div)
							?.children(
								preview
									.positioner(h.div)
									.children(
										preview
											.popup(
												h.div.class(
													'tooltip-popup relative w-72 rounded-xl border border-solid border-surface-5 bg-surface-3 text-base card-shadow outline-none',
												),
											)
											.children(
												content,
												preview.arrow(
													h.div.class(
														'tooltip-arrow size-2 border-0 border-b border-r border-solid border-surface-5 bg-surface-3',
													),
												),
											),
									),
							),
				),
		})
	},
})

const memberCard = (h: Html.H<Message>, intl: VIntl, { user, role }: TeamMember) => {
	const t = intl.formatMessage
	const date = useFormatDateTime(intl, { dateStyle: 'medium' })
	const row = (icon: Icon, text: string) =>
		h.span
			.class('flex items-center gap-2')
			.children(icon(h).class('size-4 shrink-0').attr('aria-hidden', 'true'), text)
	return h.div
		.key(user.id)
		.attrs({ role: 'dialog', 'aria-label': t(messages.profile, { username: user.username }) })
		.class('p-4')
		.children(
			h.div.class('flex items-center gap-3').children(
				UserAvatar(h, {
					key: 'avatar',
					src: user.avatarUrl ?? null,
					size: '44px',
				}),
				h.div
					.class('flex min-w-0 flex-col')
					.children(
						h.span
							.class('truncate text-lg font-bold leading-tight text-contrast')
							.children(user.username),
						h.span.class('truncate text-secondary').children(role),
					),
			),
			user.bio &&
				h.p.class('m-0 mt-3 whitespace-pre-line break-words text-primary').children(user.bio),
			h.div
				.class(
					'mt-3 flex flex-col gap-1.5 border-0 border-t border-solid border-surface-5 pt-3 text-secondary',
				)
				.children(
					row(CalendarIcon, t(messages.joined, { date: date(DateTime.toDateUtc(user.created)) })),
				),
			h.div.class('mt-4 flex items-center gap-2').children(
				ButtonLink(h, { href: userLink(user.username), type: 'colored', color: 'brand' })
					.class('flex-1')
					.children(UserIcon(h), t(messages.viewProfile)),
			),
		)
}

const organizationCard = (h: Html.H<Message>, intl: VIntl, organization: Organization) => {
	const t = intl.formatMessage
	const { id, name, slug, description, iconUrl } = organization
	return h.div
		.key(id)
		.attrs({ role: 'dialog', 'aria-label': t(messages.organizationCard, { name }) })
		.class('p-4')
		.children(
			h.div
				.class('flex items-center gap-3')
				.children(
					Avatar(h, { key: 'icon', props: { src: iconUrl ?? null, alt: name, size: '44px' } }),
					h.div
						.class('flex min-w-0 flex-col')
						.children(
							h.span.class('truncate text-lg font-bold leading-tight text-contrast').children(name),
							h.span
								.class('flex items-center gap-1 text-secondary')
								.children(
									OrganizationIcon(h).class('size-4 shrink-0').attr('aria-hidden', 'true'),
									t(messages.organization),
								),
						),
				),
			description &&
				h.p.class('m-0 mt-3 whitespace-pre-line break-words text-primary').children(description),
			ButtonLink(h, { href: orgLink(slug), type: 'colored', color: 'brand' })
				.class('mt-4 w-full')
				.attrs({ target: '_blank', rel: 'noopener' })
				.children(OrganizationIcon(h), t(messages.viewOrganization)),
		)
}
