import type { Icon } from '../../icons/Icon.ts'

import BookTextIcon from '@modrinth/assets/icons/book-text.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CrownIcon from '@modrinth/assets/icons/crown.svg?view'
import CurrencyIcon from '@modrinth/assets/icons/currency.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import MonitorSmartphoneIcon from '@modrinth/assets/icons/monitor-smartphone.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import StoreIcon from '@modrinth/assets/icons/store.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import VersionIcon from '@modrinth/assets/icons/version.svg?view'
import WikiIcon from '@modrinth/assets/icons/wiki.svg?view'
import BuyMeACoffeeIcon from '@modrinth/assets/external/bmac.svg?view'
import DiscordIcon from '@modrinth/assets/external/discord.svg?view'
import KoFiIcon from '@modrinth/assets/external/kofi.svg?view'
import OpenCollectiveIcon from '@modrinth/assets/external/opencollective.svg?view'
import PatreonIcon from '@modrinth/assets/external/patreon.svg?view'
import PayPalIcon from '@modrinth/assets/external/paypal.svg?view'
import * as DateTime from 'effect/DateTime'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { useRelativeTime } from '../../composables/how-ago.ts'
import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { formatTag } from '../../utils/tag-messages.ts'
import { Avatar } from '../base/Avatar.ts'
import { IntlFormatted } from '../base/IntlFormatted.ts'
import { getLoaderIcon } from '../base/TagIcon.ts'
import { TagItem } from '../base/TagItem.ts'
import { Tooltip } from '../floating/Tooltip.ts'

const messages = defineMessages({
	compatibility: { id: 'project.about.compatibility.title', defaultMessage: 'Compatibility' },
	minecraftJava: {
		id: 'project.about.compatibility.game.minecraftJava',
		defaultMessage: 'Minecraft: Java Edition',
	},
	platforms: { id: 'project.about.compatibility.platforms', defaultMessage: 'Platforms' },
	environments: {
		id: 'project.about.compatibility.environments',
		defaultMessage: 'Supported environments',
	},
	clientSide: {
		id: 'project.about.compatibility.environments.client-side',
		defaultMessage: 'Client-side',
	},
	serverSide: {
		id: 'project.about.compatibility.environments.server-side',
		defaultMessage: 'Server-side',
	},
	dedicatedServersOnly: {
		id: 'project.about.compatibility.environments.dedicated-servers-only',
		defaultMessage: 'Dedicated servers only',
	},
	singleplayerOnly: {
		id: 'project.about.compatibility.environments.singleplayer-only',
		defaultMessage: 'Singleplayer only',
	},
	singleplayer: {
		id: 'project.about.compatibility.environments.singleplayer',
		defaultMessage: 'Singleplayer',
	},
	clientAndServer: {
		id: 'project.about.compatibility.environments.client-and-server',
		defaultMessage: 'Client and server',
	},
	linksTitle: { id: 'project.about.links.title', defaultMessage: 'Links' },
	issues: { id: 'project.about.links.issues', defaultMessage: 'Report issues' },
	source: { id: 'project.about.links.source', defaultMessage: 'View source' },
	wiki: { id: 'project.about.links.wiki', defaultMessage: 'Visit wiki' },
	discord: { id: 'project.about.links.discord', defaultMessage: 'Join Discord server' },
	site: { id: 'project.about.links.site', defaultMessage: 'Visit site' },
	store: { id: 'project.about.links.store', defaultMessage: 'Visit store' },
	donateBmac: { id: 'project.about.links.donate.bmac', defaultMessage: 'Buy Me a Coffee' },
	donatePatreon: { id: 'project.about.links.donate.patreon', defaultMessage: 'Donate on Patreon' },
	donatePayPal: { id: 'project.about.links.donate.paypal', defaultMessage: 'Donate on PayPal' },
	donateKoFi: { id: 'project.about.links.donate.kofi', defaultMessage: 'Donate on Ko-fi' },
	donateGithub: { id: 'project.about.links.donate.github', defaultMessage: 'Sponsor on GitHub' },
	donateGeneric: { id: 'project.about.links.donate.generic', defaultMessage: 'Donate' },
	tags: { id: 'project.about.tags.title', defaultMessage: 'Tags' },
	creators: { id: 'project.about.creators.title', defaultMessage: 'Creators' },
	owner: { id: 'project.about.creators.owner', defaultMessage: 'Project owner' },
	organization: { id: 'project.about.creators.organization', defaultMessage: 'Organization' },
	licensed: { id: 'project.about.details.licensed', defaultMessage: 'Licensed {license}' },
})

/** The old `.project-sidebar-section`: one block of the right column, divided from the next. */
const section = <M>(h: Html.H<M>) =>
	h.div.class(
		'flex flex-col gap-2 border-0 border-b border-solid border-(--brand-gradient-border) p-4',
	)

const heading = <M>(h: Html.H<M>, text: string) => h.h2.class('m-0 text-lg').children(text)

const subheading = <M>(h: Html.H<M>, text: string) =>
	h.h3.class('m-0 text-base font-normal text-primary').children(text)

type CompatibilityProject = {
	readonly projectType: string
	readonly loaders: ReadonlyArray<string>
	readonly versions: ReadonlyArray<string>
}

type CompatibilityV3 = {
	readonly projectTypes?: ReadonlyArray<string> | undefined
	readonly mrpackLoaders?: ReadonlyArray<string> | null | undefined
	readonly environment?: ReadonlyArray<string> | undefined
}

const environmentTags: ReadonlyArray<{
	readonly icon: Icon
	readonly message: (typeof messages)[keyof typeof messages]
	readonly environments: ReadonlyArray<string>
}> = [
	{
		icon: ClientIcon,
		message: messages.clientSide,
		environments: [
			'client_only',
			'client_only_server_optional',
			'client_or_server',
			'client_or_server_prefers_both',
		],
	},
	{
		icon: ServerIcon,
		message: messages.serverSide,
		environments: [
			'server_only',
			'server_only_client_optional',
			'client_or_server',
			'client_or_server_prefers_both',
		],
	},
	{
		icon: ServerIcon,
		message: messages.dedicatedServersOnly,
		environments: ['dedicated_server_only'],
	},
	{ icon: UserIcon, message: messages.singleplayerOnly, environments: ['singleplayer_only'] },
	{ icon: UserIcon, message: messages.singleplayer, environments: ['server_only'] },
	{
		icon: MonitorSmartphoneIcon,
		message: messages.clientAndServer,
		environments: [
			'client_and_server',
			'client_only_server_optional',
			'server_only_client_optional',
			'client_or_server_prefers_both',
		],
	},
]

/** Game versions, platforms and supported environments of a project, as the old sidebar showed. */
export const ProjectSidebarCompatibility = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
		projectV3,
		versionLabels,
		onPlatform,
	}: {
		readonly intl: VIntl
		readonly project: CompatibilityProject
		readonly projectV3?: CompatibilityV3 | undefined
		/** The project's game versions, grouped for display. */
		readonly versionLabels: ReadonlyArray<string>
		/** The message a platform tag sends, which opens Browse for it. */
		readonly onPlatform: (platform: string) => M
	},
) => {
	if (project.versions.length === 0) return false
	const mrpack = projectV3?.mrpackLoaders
	const noModpackLoader =
		(projectV3?.projectTypes?.includes('modpack') === true &&
			mrpack?.length === 1 &&
			mrpack[0] === 'minecraft') ||
		mrpack?.length === 0
	const environments = projectV3?.environment ?? []
	const showEnvironments =
		(projectV3?.projectTypes?.some((type) => type === 'mod' || type === 'modpack') ?? false) &&
		environments.some((environment) => environment !== 'unknown')
	const tags = environmentTags.filter((tag) =>
		environments.some((environment) => tag.environments.includes(environment)),
	)
	return section(h).children(
		heading(h, intl.formatMessage(messages.compatibility)),
		h.section
			.class('flex flex-col gap-2')
			.children(
				subheading(h, intl.formatMessage(messages.minecraftJava)),
				h.div
					.class('flex flex-wrap gap-1')
					.children(
						versionLabels.map((version) => TagItem(h).key(`version-${version}`).children(version)),
					),
			),
		project.projectType !== 'resourcepack' &&
			h.section.class('flex flex-col gap-2').children(
				subheading(h, intl.formatMessage(messages.platforms)),
				h.div.class('flex flex-wrap gap-1').children(
					noModpackLoader
						? TagItem(h).class('border !border-solid border-surface-5').children('No mod loader')
						: project.loaders.map((platform) => {
								const icon = getLoaderIcon(platform)
								const tag = TagItem(h, { onClick: onPlatform(platform) })
									.key(`platform-${platform}`)
									.style({ '--_color': `var(--color-platform-${platform})` })
								return tag.children(icon?.(h), formatTag(intl.formatMessage, platform, 'loader'))
							}),
				),
			),
		showEnvironments &&
			h.section
				.class('flex flex-col gap-2')
				.children(
					subheading(h, intl.formatMessage(messages.environments)),
					h.div
						.class('flex flex-wrap gap-1')
						.children(
							tags.map((tag) =>
								TagItem(h)
									.key(`environment-${tag.message.id}`)
									.children(tag.icon(h), intl.formatMessage(tag.message)),
							),
						),
				),
	)
}

type LinksProject = {
	readonly issuesUrl?: string | null | undefined
	readonly sourceUrl?: string | null | undefined
	readonly wikiUrl?: string | null | undefined
	readonly discordUrl?: string | null | undefined
	readonly donationUrls?: ReadonlyArray<{ readonly id: string; readonly url: string }> | null
}

const donation = (id: string): { icon: Icon; label: keyof typeof messages } => {
	switch (id) {
		case 'bmac':
			return { icon: BuyMeACoffeeIcon, label: 'donateBmac' }
		case 'patreon':
			return { icon: PatreonIcon, label: 'donatePatreon' }
		case 'ko-fi':
			return { icon: KoFiIcon, label: 'donateKoFi' }
		case 'paypal':
			return { icon: PayPalIcon, label: 'donatePayPal' }
		case 'open-collective':
			return { icon: OpenCollectiveIcon, label: 'donateGeneric' }
		case 'github':
			return { icon: HeartIcon, label: 'donateGithub' }
		default:
			return { icon: CurrencyIcon, label: 'donateGeneric' }
	}
}

/** The project's outside links, then its donation links. */
export const ProjectSidebarLinks = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
		projectV3,
	}: {
		readonly intl: VIntl
		readonly project: LinksProject
		readonly projectV3?:
			| {
					readonly linkUrls?: Readonly<Record<string, { readonly url: string } | null>> | undefined
			  }
			| undefined
	},
) => {
	const site = projectV3?.linkUrls?.site?.url
	const store = projectV3?.linkUrls?.store?.url
	const donations = project.donationUrls ?? []
	const links = [
		{ key: 'issues', url: project.issuesUrl, icon: IssuesIcon, label: messages.issues },
		{ key: 'source', url: project.sourceUrl, icon: CodeIcon, label: messages.source },
		{ key: 'wiki', url: project.wikiUrl, icon: WikiIcon, label: messages.wiki },
		{ key: 'discord', url: project.discordUrl, icon: DiscordIcon, label: messages.discord },
		{ key: 'site', url: site, icon: GlobeIcon, label: messages.site },
		{ key: 'store', url: store, icon: StoreIcon, label: messages.store },
	].filter((link): link is typeof link & { url: string } => Boolean(link.url))
	if (links.length === 0 && donations.length === 0) return false
	const anchor = (key: string, url: string, icon: Icon, label: string) =>
		h.a
			.key(key)
			.attrs({ href: url, target: '_blank', rel: 'noopener nofollow ugc' })
			.class('flex w-fit items-center gap-2 leading-[1.2] text-primary hover:underline')
			.children(
				icon(h).attr('aria-hidden', 'true'),
				label,
				ExternalIcon(h).attr('aria-hidden', 'true').class('external-icon'),
			)
	return section(h).children(
		heading(h, intl.formatMessage(messages.linksTitle)),
		h.div.class('flex flex-col gap-3 font-semibold').children(
			links.map((link) => anchor(link.key, link.url, link.icon, intl.formatMessage(link.label))),
			links.length > 0 && donations.length > 0 && h.hr.class('my-0.5 w-full border-button-border'),
			donations.map((entry, index) => {
				const { icon, label } = donation(entry.id)
				return anchor(`donation-${index}`, entry.url, icon, intl.formatMessage(messages[label]))
			}),
		),
	)
}

/** Every category the project carries, each opening Browse for it. */
export const ProjectSidebarTags = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
	}: {
		readonly intl: VIntl
		readonly project: {
			readonly categories: ReadonlyArray<string>
			readonly additionalCategories: ReadonlyArray<string>
		}
		readonly onTag?: ((tag: string) => M) | undefined
	},
) => {
	const all = [...project.categories, ...project.additionalCategories]
	if (all.length === 0) return false
	return section(h).children(
		heading(h, intl.formatMessage(messages.tags)),
		h.div
			.class('flex flex-wrap gap-1')
			.children(all.map((tag) => TagItem(h).key(tag).children(formatTag(intl.formatMessage, tag)))),
	)
}

type Member = {
	readonly role: string
	readonly accepted: boolean
	readonly isOwner?: boolean | undefined
	readonly user: {
		readonly id: string
		readonly username: string
		readonly avatarUrl?: string | null | undefined
	}
}

/** The team: its owner first, then the rest by role and name. */
export const ProjectSidebarCreators = <M>(
	h: Html.H<M>,
	{
		intl,
		members,
		userLink,
	}: {
		readonly intl: VIntl
		readonly members: ReadonlyArray<Member>
		readonly userLink: (username: string) => string
	},
) => {
	const accepted = members.filter((member) => member.accepted)
	const owner = accepted.find((member) => member.isOwner === true)
	const rest = accepted
		.filter((member) => member !== owner)
		.sort((a, b) =>
			a.role === b.role
				? a.user.username.localeCompare(b.user.username)
				: a.role.localeCompare(b.role),
		)
	return section(h).children(
		h.h2.class('m-0 text-lg font-semibold').children(intl.formatMessage(messages.creators)),
		h.div.class('flex flex-col gap-3 font-semibold').children(
			(owner === undefined ? rest : [owner, ...rest]).map((member) =>
				h.a
					.key(member.user.id)
					.attr('href', userLink(member.user.username))
					.class('group flex w-fit items-center gap-2 leading-[1.2] text-primary')
					.children(
						Avatar(h, {
							key: `member:${member.user.id}`,
							props: {
								src: member.user.avatarUrl ?? null,
								alt: member.user.username,
								size: '32px',
								circle: true,
							},
						}),
						h.div
							.class('flex flex-col')
							.children(
								h.span
									.class('flex w-full flex-nowrap items-center gap-1 group-hover:underline')
									.children(
										h.span.class('min-w-0 overflow-hidden truncate').children(member.user.username),
										member === owner &&
											CrownIcon(h)
												.class('text-brand-orange')
												.attr('aria-label', intl.formatMessage(messages.owner)),
									),
								h.span.class('text-sm font-normal text-secondary').children(member.role),
							),
					),
			),
		),
	)
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const licenseName = (id: string) =>
	id === 'LicenseRef-All-Rights-Reserved'
		? 'ARR'
		: id.includes('LicenseRef')
			? id.replaceAll('LicenseRef-', '').replaceAll('-', ' ')
			: id

/** License and dates, as the old sidebar listed them. */
export const ProjectSidebarDetails = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
	}: {
		readonly intl: VIntl
		readonly project: {
			readonly license: { readonly id: string; readonly url?: string | null | undefined }
			readonly published: DateTime.Utc
			readonly approved?: DateTime.Utc | null | undefined
			readonly updated: DateTime.Utc
			readonly versions: ReadonlyArray<string>
		}
	},
) => {
	const relative = useRelativeTime(intl)
	const full = useFormatDateTime(intl, { timeStyle: 'short', dateStyle: 'long' })
	const row = (key: string, icon: Icon, text: string, date: Date) =>
		Tooltip(h, {
			key,
			text: full(date),
			trigger: h.button
				.attr('type', 'button')
				.class(
					'm-0 flex cursor-default items-start gap-2 border-0 bg-transparent p-0 text-left font-[inherit] text-[inherit] text-primary [&>span]:min-w-0 [&>svg]:mt-px [&>svg]:shrink-0',
				)
				.children(icon(h).attr('aria-hidden', 'true'), h.span.children(text)),
		})
	const published = DateTime.toDateUtc(project.published)
	const approved =
		project.approved === undefined || project.approved === null
			? null
			: DateTime.toDateUtc(project.approved)
	const updated = DateTime.toDateUtc(project.updated)
	const license = licenseName(project.license.id)
	return h.div
		.class(
			'flex flex-col gap-2 border-0 border-b border-solid border-(--brand-gradient-border) p-4',
		)
		.children(
			h.div.class('flex flex-col gap-3').children(
				heading(h, intl.formatMessage(commonMessages.detailsLabel)),
				h.div.class('flex flex-col gap-3').children(
					h.div
						.key('license')
						.class('flex items-start gap-2 [&>div]:min-w-0 [&>svg]:mt-px [&>svg]:shrink-0')
						.children(
							BookTextIcon(h).attr('aria-hidden', 'true'),
							h.div.children(
								IntlFormatted(h, {
									intl,
									messageId: messages.licensed,
									tags: {
										'~license': () =>
											project.license.url
												? h.a
														.attrs({
															href: project.license.url,
															target: '_blank',
															rel: 'noopener nofollow ugc',
														})
														.class('text-link hover:underline')
														.children(license)
												: h.span.children(license),
									},
								}),
							),
						),
					approved === null
						? row(
								'created',
								CalendarIcon,
								capitalize(
									intl.formatMessage(commonMessages.projectCreated, {
										date: relative(published),
									}),
								),
								published,
							)
						: row(
								'published',
								CalendarIcon,
								capitalize(
									intl.formatMessage(commonMessages.projectPublished, {
										date: relative(approved),
									}),
								),
								approved,
							),
					project.versions.length > 0 &&
						row(
							'updated',
							VersionIcon,
							capitalize(
								intl.formatMessage(commonMessages.projectUpdated, {
									date: relative(updated),
								}),
							),
							updated,
						),
				),
			),
		)
}
