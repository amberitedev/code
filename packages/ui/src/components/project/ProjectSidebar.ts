import type { Icon } from '../../icons/Icon.ts'

import BookTextIcon from '@modrinth/assets/icons/book-text.svg?view'
import BrainCogIcon from '@modrinth/assets/icons/brain-cog.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import CircleDollarSignIcon from '@modrinth/assets/icons/circle-dollar-sign.svg?view'
import ClientIcon from '@modrinth/assets/icons/client.svg?view'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import CrownIcon from '@modrinth/assets/icons/crown.svg?view'
import CurrencyIcon from '@modrinth/assets/icons/currency.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import GitForkIcon from '@modrinth/assets/icons/git-fork.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import MegaphoneIcon from '@modrinth/assets/icons/megaphone.svg?view'
import MonitorCogIcon from '@modrinth/assets/icons/monitor-cog.svg?view'
import MonitorSmartphoneIcon from '@modrinth/assets/icons/monitor-smartphone.svg?view'
import OrganizationIcon from '@modrinth/assets/icons/organization.svg?view'
import RadioTowerIcon from '@modrinth/assets/icons/radio-tower.svg?view'
import ScaleIcon from '@modrinth/assets/icons/scale.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import SparklesIcon from '@modrinth/assets/icons/sparkles.svg?view'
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
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { useRelativeTime } from '../../composables/how-ago.ts'
import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { SERVER_LANGUAGES } from '../../utils/server-search.ts'
import { formatTag } from '../../utils/tag-messages.ts'
import { Avatar } from '../base/Avatar.ts'
import { BasicMarkdownText } from '../base/BasicMarkdownText.ts'
import { ButtonFrame } from '../base/buttons/ButtonFrame.ts'
import { IntlFormatted } from '../base/IntlFormatted.ts'
import { getLoaderIcon } from '../base/TagIcon.ts'
import { TagItem } from '../base/TagItem.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { ServerPing, ServerRegion } from './server/ServerCardParts.ts'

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
	site: { id: 'project.about.links.site', defaultMessage: 'Visit website' },
	store: { id: 'project.about.links.store', defaultMessage: 'Visit store page' },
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
	serverDetails: { id: 'project.about.server.title', defaultMessage: 'Server details' },
	serverAddressTooltip: {
		id: 'project.about.server.address.tooltip',
		defaultMessage: 'Copy Java server address',
	},
	requiredContent: {
		id: 'project.about.server.requiredContent',
		defaultMessage: 'Required content',
	},
	recommendedVersion: {
		id: 'project.about.server.recommendedVersion',
		defaultMessage: '(Recommended)',
	},
	region: { id: 'project.about.server.region', defaultMessage: 'Region' },
	languages: { id: 'project.about.server.languages', defaultMessage: 'Languages' },
	customModpack: {
		id: 'project.server.customModpackTooltip',
		defaultMessage: 'This project uses a custom modpack',
	},
	downloadModpack: {
		id: 'project.about.server.downloadModpack',
		defaultMessage: 'Download modpack',
	},
	licensed: { id: 'project.about.details.licensed', defaultMessage: 'Licensed {license}' },
	advertising: {
		id: 'project.disclosure.advertising.title',
		defaultMessage: 'Contains advertising',
	},
	paidFeatures: {
		id: 'project.disclosure.paid-features.title',
		defaultMessage: 'Contains paid features',
	},
	aiGenerated: {
		id: 'project.disclosure.ai-generated-content.title',
		defaultMessage: 'Contains AI-generated {types}',
	},
	aiFunctionality: {
		id: 'project.disclosure.ai-functionality.title',
		defaultMessage: 'Generative AI functionality',
	},
	derivativeWork: {
		id: 'project.disclosure.derivative-work.title',
		defaultMessage: 'This is a derivative work of:',
	},
	showMore: {
		id: 'project.disclosure.derivative-work.show-more',
		defaultMessage: 'Show {count} more',
	},
	showFewer: {
		id: 'project.disclosure.derivative-work.show-fewer',
		defaultMessage: 'Show fewer',
	},
	telemetry: {
		id: 'project.disclosure.telemetry.title',
		defaultMessage:
			'Contains {consent, select, opt_in {opt-in telemetry} opt_out {opt-out telemetry} always_active {always-active telemetry} other {telemetry}}',
	},
	photosensitivity: {
		id: 'project.disclosure.photosensitivity.title',
		defaultMessage: 'Photosensitivity warning',
	},
	systemInteractions: {
		id: 'project.disclosure.system-interactions.title',
		defaultMessage: 'Contains external system interactions',
	},
	aiCode: { id: 'project.disclosure.ai-generated-content.use.code', defaultMessage: 'code' },
	aiAssets: { id: 'project.disclosure.ai-generated-content.use.assets', defaultMessage: 'assets' },
	aiText: { id: 'project.disclosure.ai-generated-content.use.text', defaultMessage: 'text' },
	aiContent: {
		id: 'project.disclosure.ai-generated-content.use.content',
		defaultMessage: 'content',
	},
})

/** The old `.project-sidebar-section`: one block of the right column, divided from the next. */
const section = <M>(h: Html.H<M>) =>
	h.div.class(
		'flex flex-col gap-2 border-0 border-b border-solid border-(--brand-gradient-border) p-4',
	)

const heading = <M>(h: Html.H<M>, text: string) =>
	h.h2.class('m-0 text-lg font-semibold leading-none text-contrast').children(text)

const subheading = <M>(h: Html.H<M>, text: string) =>
	h.h3.class('m-0 text-base font-normal leading-none text-primary').children(text)

/** The environment tags a project or version with these environments shows. */
export const environmentTagsOf = (environments: string | ReadonlyArray<string>) => {
	const list = typeof environments === 'string' ? [environments] : environments
	return environmentTags.filter((tag) =>
		list.some((environment) => tag.environments.includes(environment)),
	)
}

type CompatibilityProject = {
	readonly projectType: string
	readonly loaders: ReadonlyArray<string>
	readonly versions: ReadonlyArray<string>
	readonly clientSide: string
	readonly serverSide: string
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

/** The environments v2 knows of, for a mod or modpack whose v3 environments are unknown. */
const legacyEnvironmentTags = ({
	projectType,
	clientSide: client,
	serverSide: server,
}: CompatibilityProject) => {
	if (projectType !== 'mod' && projectType !== 'modpack') return []
	if (client === server && (client === 'unsupported' || client === 'unknown')) return []
	const bothOptional = client === 'optional' && server === 'optional'
	const known = (side: string) => side !== 'unsupported' && side !== 'unknown'
	return [
		...((client === 'required' && server !== 'required') || bothOptional
			? [{ icon: ClientIcon, message: messages.clientSide }]
			: []),
		...((server === 'required' && client !== 'required') || bothOptional
			? [{ icon: ServerIcon, message: messages.serverSide }]
			: []),
		...(known(client) && known(server)
			? [{ icon: MonitorSmartphoneIcon, message: messages.clientAndServer }]
			: []),
	]
}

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
	const tags = showEnvironments ? environmentTagsOf(environments) : legacyEnvironmentTags(project)
	return section(h).children(
		heading(h, intl.formatMessage(messages.compatibility)),
		h.section
			.class('flex flex-col gap-3')
			.children(
				subheading(h, intl.formatMessage(messages.minecraftJava)),
				h.div
					.class('flex flex-wrap gap-1')
					.children(
						versionLabels.map((version) => TagItem(h).key(`version-${version}`).children(version)),
					),
			),
		project.projectType !== 'resourcepack' &&
			h.section.class('flex flex-col gap-3').children(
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
		(showEnvironments || tags.length > 0) &&
			h.section
				.class('flex flex-col gap-3')
				.children(
					subheading(h, intl.formatMessage(messages.environments)).class(
						!showEnvironments && '!font-semibold',
					),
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
	readonly accepted?: boolean | undefined
	readonly isOwner?: boolean | undefined
	readonly user: {
		readonly id: string
		readonly username: string
		readonly avatarUrl?: string | null | undefined
	}
}

/** The team, with its organization first when it has one: the owner, then the rest by role and name. */
export const ProjectSidebarCreators = <M>(
	h: Html.H<M>,
	{
		intl,
		members,
		organization,
		userLink,
		orgLink,
		carded,
	}: {
		readonly intl: VIntl
		readonly members: ReadonlyArray<Member>
		readonly organization?:
			| {
					readonly id: string
					readonly slug: string
					readonly name: string
					readonly iconUrl?: string | null | undefined
					readonly members?: ReadonlyArray<Member> | undefined
			  }
			| null
			| undefined
		readonly userLink: (username: string) => string
		readonly orgLink: (slug: string) => string
		/** Lets a creator's link open their card, by the id of the user or the organization. */
		readonly carded: <B extends View.PartTarget<'a'>>(link: B, id: string) => ReturnType<B['attr']>
	},
) => {
	const accepted = members.filter((member) => member.accepted !== false)
	const owner = accepted.find((member) =>
		organization
			? (organization.members ?? []).some(
					(orgMember) => orgMember.user.id === member.user.id && orgMember.isOwner === true,
				)
			: member.isOwner === true,
	)
	const rest = accepted
		.filter((member) => member !== owner)
		.sort((a, b) =>
			a.role === b.role
				? a.user.username.localeCompare(b.user.username)
				: a.role.localeCompare(b.role),
		)
	const sorted = owner === undefined ? rest : [owner, ...rest]
	return section(h).children(
		heading(h, intl.formatMessage(messages.creators)),
		h.div.class('flex flex-col gap-3 font-semibold').children(
			!organization &&
				sorted.length === 0 &&
				h.span.class('text-red').children("Error: Project has no members. This shouldn't happen."),
			organization
				? [
						carded(h.a.key('organization'), organization.id)
							.attrs({ href: orgLink(organization.slug), target: '_blank', rel: 'noopener' })
							.class('group/creator flex w-fit items-center gap-2 leading-[1.2] text-primary')
							.children(
								Avatar(h, {
									key: 'organization-avatar',
									props: {
										src: organization.iconUrl ?? null,
										alt: organization.name,
										size: '32px',
									},
								}),
								h.div
									.class('flex flex-col flex-nowrap justify-center')
									.children(
										h.span
											.class('font-medium group-hover/creator:underline')
											.children(organization.name),
										h.span
											.class('flex items-center gap-1 text-sm font-normal text-secondary')
											.children(OrganizationIcon(h), intl.formatMessage(messages.organization)),
									),
							),
						sorted.length > 0 &&
							h.hr.key('organization-divider').class('my-0.5 w-full border-button-border'),
					]
				: false,
			sorted.map((member) =>
				carded(h.a.key(member.user.id), member.user.id)
					.attr('href', userLink(member.user.username))
					.class('group/creator flex w-fit items-center gap-2 leading-[1.2] text-primary')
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
						h.div.class('flex flex-col').children(
							h.span
								.class('flex w-full flex-nowrap items-center gap-1 group-hover/creator:underline')
								.children(
									h.span.class('min-w-0 overflow-hidden truncate').children(member.user.username),
									member.isOwner === true &&
										Tooltip(h, {
											key: `owner:${member.user.username}`,
											text: intl.formatMessage(messages.owner),
											trigger: h.button
												.attrs({ type: 'button', 'aria-label': intl.formatMessage(messages.owner) })
												.class('m-0 flex cursor-default border-0 bg-transparent p-0')
												.children(CrownIcon(h).class('text-brand-orange')),
										}),
								),
							h.span.class('text-sm font-normal text-secondary').children(member.role),
						),
					),
			),
		),
	)
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The license as the sidebar names it: `ARR`, a `LicenseRef` made readable, or its SPDX id. */
export const licenseName = (id: string) =>
	id === 'LicenseRef-All-Rights-Reserved'
		? 'ARR'
		: id.includes('LicenseRef')
			? id.replaceAll('LicenseRef-', '').replaceAll('-', ' ')
			: id

/** Whether the license's text can be shown in a modal: Modrinth has the text of an SPDX id. */
export const licenseHasText = (license: {
	readonly id: string
	readonly url?: string | null | undefined
}) =>
	license.url === null || license.url === undefined || license.url === ''
		? license.id === 'LicenseRef-All-Rights-Reserved' || !license.id.includes('LicenseRef')
		: false

/** A disclosure a project makes, as the sidebar lists it. */
export type SidebarDisclosure = {
	readonly type: string
	readonly note?: string | null | undefined
	readonly uses?: ReadonlyArray<string> | undefined
	readonly consent?: string | undefined
	readonly dataCollected?: ReadonlyArray<string> | undefined
	readonly features?: ReadonlyArray<string> | undefined
	readonly sources?:
		| ReadonlyArray<{
				readonly label: string
				readonly link?: string | null | undefined
				readonly note?: string | null | undefined
		  }>
		| undefined
}

const AI_USE_ORDER = ['code', 'assets', 'text']
const DERIVATIVE_SOURCES_PREVIEW_LIMIT = 3

/** Disclosures, license and dates, as the old sidebar listed them. */
export const ProjectSidebarDetails = <M>(
	h: Html.H<M>,
	{
		intl,
		project,
		disclosures,
		hideLicense = false,
		showFollowers = false,
		derivativeExpanded,
		onLicense,
		onLicenseHover,
		onToggleDerivative,
	}: {
		readonly intl: VIntl
		readonly project: {
			readonly license: { readonly id: string; readonly url?: string | null | undefined }
			readonly followers: number
			readonly status: string
			readonly published: DateTime.Utc
			readonly approved?: DateTime.Utc | null | undefined
			readonly queued?: DateTime.Utc | null | undefined
			readonly updated: DateTime.Utc
			readonly versions: ReadonlyArray<string>
		}
		readonly disclosures: ReadonlyArray<SidebarDisclosure>
		readonly hideLicense?: boolean
		readonly showFollowers?: boolean
		readonly derivativeExpanded: boolean
		readonly onLicense: M
		readonly onLicenseHover: M
		readonly onToggleDerivative: M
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
	const item = (key: string, icon: Icon, content: View.Content<M>, className?: string) =>
		h.div
			.key(key)
			.class('flex items-start gap-2 [&>div]:min-w-0 [&>svg]:mt-px [&>svg]:shrink-0', className)
			.children(icon(h).attr('aria-hidden', 'true'), content)
	const note = (text: string | null | undefined) =>
		text
			? h.span
					.class('text-sm text-secondary')
					.children(BasicMarkdownText(h, { text, target: '_blank' }))
			: false
	const lines = (texts: ReadonlyArray<string> | undefined) =>
		(texts ?? []).map((text, index) =>
			h.span
				.key(`${text}-${index}`)
				.class('text-sm text-secondary')
				.children(BasicMarkdownText(h, { text, target: '_blank' })),
		)
	const find = (type: string) => disclosures.find((disclosure) => disclosure.type === type)
	const titled = (
		message: Parameters<VIntl['formatMessage']>[0],
		values?: Record<string, string>,
	) => capitalize(intl.formatMessage(message, values))
	const noted = (
		key: string,
		type: string,
		icon: Icon,
		message: Parameters<VIntl['formatMessage']>[0],
		className?: string,
	) => {
		const found = find(type)
		return (
			found !== undefined &&
			item(
				key,
				icon,
				h.div
					.class('flex flex-col gap-1')
					.children(h.span.children(titled(message)), note(found.note)),
				className,
			)
		)
	}
	const ai = find('ai_content')
	const telemetry = find('telemetry')
	const paid = find('paid_features')
	const derivative = find('derivative_work')
	const sources = derivative?.sources ?? []
	const shownSources =
		derivativeExpanded || sources.length <= DERIVATIVE_SOURCES_PREVIEW_LIMIT
			? sources
			: sources.slice(0, DERIVATIVE_SOURCES_PREVIEW_LIMIT)
	const published = DateTime.toDateUtc(project.published)
	const approved =
		project.approved === undefined || project.approved === null
			? null
			: DateTime.toDateUtc(project.approved)
	const queued =
		project.queued === undefined || project.queued === null
			? null
			: DateTime.toDateUtc(project.queued)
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
					noted(
						'photosensitivity',
						'epilepsy_triggers',
						EyeIcon,
						messages.photosensitivity,
						'text-orange',
					),
					ai !== undefined &&
						item(
							'ai',
							SparklesIcon,
							h.div.class('flex flex-col gap-1').children(
								h.span.children(
									titled(messages.aiGenerated, {
										types:
											AI_USE_ORDER.filter((use) => ai.uses?.includes(use)).length === 0
												? intl.formatMessage(messages.aiContent)
												: new Intl.ListFormat(intl.locale, {
														style: 'long',
														type: 'conjunction',
													}).format(
														AI_USE_ORDER.filter((use) => ai.uses?.includes(use)).map((use) =>
															intl.formatMessage(
																use === 'code'
																	? messages.aiCode
																	: use === 'assets'
																		? messages.aiAssets
																		: messages.aiText,
															),
														),
													),
									}),
								),
								note(ai.note),
							),
						),
					noted('ai-functionality', 'ai_functionality', BrainCogIcon, messages.aiFunctionality),
					noted('advertising', 'advertisements', MegaphoneIcon, messages.advertising),
					paid !== undefined &&
						item(
							'paid',
							CircleDollarSignIcon,
							h.div
								.class('flex flex-col gap-1')
								.children(h.span.children(titled(messages.paidFeatures)), lines(paid.features)),
						),
					telemetry !== undefined &&
						item(
							'telemetry',
							RadioTowerIcon,
							h.div
								.class('flex flex-col gap-1')
								.children(
									h.span.children(titled(messages.telemetry, { consent: telemetry.consent ?? '' })),
									lines(telemetry.dataCollected),
								),
						),
					noted('system', 'system_interactions', MonitorCogIcon, messages.systemInteractions),
					!hideLicense &&
						item(
							'license',
							BookTextIcon,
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
												: licenseHasText(project.license)
													? h.span
															.class('cursor-pointer text-link hover:underline')
															.on('pointerenter', onLicenseHover)
															.on('click', onLicense)
															.children(license)
													: h.span.children(license),
									},
								}),
							),
						),
					derivative !== undefined &&
						item(
							'derivative',
							GitForkIcon,
							h.div.class('flex flex-col gap-2').children(
								h.span.children(titled(messages.derivativeWork)),
								shownSources.map((source, index) =>
									h.div
										.key(`${source.label}-${index}`)
										.class('flex flex-col gap-1')
										.children(
											source.link
												? h.a
														.attrs({
															href: source.link,
															target: '_blank',
															rel: 'noopener nofollow ugc',
														})
														.class('min-w-0 break-words text-sm text-blue hover:underline')
														.children(source.label, ExternalIcon(h))
												: h.span
														.class('text-sm')
														.children(
															BasicMarkdownText(h, { text: source.label, target: '_blank' }),
														),
											note(source.note),
										),
								),
								sources.length > DERIVATIVE_SOURCES_PREVIEW_LIMIT &&
									h.button
										.key('derivative-toggle')
										.attr('type', 'button')
										.class(
											'flex w-fit cursor-pointer items-center gap-1 border-none bg-transparent p-0 text-sm font-semibold text-secondary transition-transform active:scale-95',
										)
										.on('click', onToggleDerivative)
										.children(
											DropdownIcon(h).class(
												'h-4 w-4 transition-transform',
												derivativeExpanded && 'rotate-180',
											),
											derivativeExpanded
												? intl.formatMessage(messages.showFewer)
												: intl.formatMessage(messages.showMore, {
														count: sources.length - DERIVATIVE_SOURCES_PREVIEW_LIMIT,
													}),
										),
							),
						),
					showFollowers &&
						item(
							'followers',
							HeartIcon,
							h.div.children(
								intl.formatMessage(commonMessages.projectFollowers, { count: project.followers }),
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
					project.status === 'processing' &&
						queued !== null &&
						row(
							'submitted',
							ScaleIcon,
							capitalize(
								intl.formatMessage(commonMessages.projectSubmitted, { date: relative(queued) }),
							),
							queued,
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

/** The modpack a server project requires, as the old sidebar's card showed it. */
export type RequiredContent = {
	readonly name: string
	readonly versionNumber: string
	readonly icon?: string | null | undefined
	/** The server project is its own modpack, which a tooltip says. */
	readonly custom: boolean
	/** Where the modpack and that version of it open, unless it is this project's own. */
	readonly href?: string | undefined
	readonly versionHref?: string | undefined
	readonly downloadUrl?: string | undefined
}

/** A server project's address, required modpack, Minecraft versions, region, ping and languages. */
export const ProjectSidebarServerInfo = <M>(
	h: Html.H<M>,
	{
		intl,
		address,
		requiredContent,
		versions,
		loaders,
		ping,
		statusOnline,
		showPing,
		region,
		languages,
		onCopy,
	}: {
		readonly intl: VIntl
		readonly address: string
		readonly requiredContent: RequiredContent | null
		/** Recommended first, each as the tag reads. */
		readonly versions: ReadonlyArray<{ readonly label: string; readonly recommended: boolean }>
		readonly loaders: ReadonlyArray<string>
		readonly ping: number | undefined
		readonly statusOnline: boolean
		readonly showPing: boolean
		readonly region: string | null | undefined
		readonly languages: ReadonlyArray<string>
		readonly onCopy: M
	},
) => {
	const title = (text: string) =>
		h.h3.class('m-0 text-base font-semibold leading-none text-primary').children(text)
	const line = (
		key: string,
		className: string,
		tooltip: string,
		text: string,
		href: string | undefined,
	) =>
		Tooltip(h, {
			key,
			text: tooltip,
			trigger: h.a
				.attrs({ href, tabindex: '0' })
				.class(
					'block max-w-full truncate text-sm text-primary',
					className,
					href !== undefined && 'hover:underline',
				)
				.children(text),
		})
	const hasVersions = versions.length > 0
	if (
		address === '' &&
		requiredContent === null &&
		!hasVersions &&
		languages.length === 0 &&
		ping === undefined
	)
		return false
	return section(h).children(
		heading(h, intl.formatMessage(messages.serverDetails)),
		address !== '' &&
			Tooltip(h, {
				key: 'address',
				text: intl.formatMessage(messages.serverAddressTooltip),
				trigger: h.button
					.attr('type', 'button')
					.on('click', onCopy)
					.class(
						'm-0 flex h-12 w-full cursor-pointer items-center justify-between gap-2 rounded-2xl border-0 bg-button-bg py-0 pl-3 pr-1.5 text-left font-[inherit] text-[length:inherit] text-primary transition-all hover:bg-button-bg-hover hover:brightness-125 active:scale-95',
					)
					.children(
						h.span.class('min-w-0 truncate font-semibold').children(address),
						h.span
							.class('grid h-9 w-9 shrink-0 place-content-center')
							.children(CopyIcon(h).class('shrink-0').attr('aria-hidden', 'true')),
					),
			}),
		requiredContent !== null &&
			h.section
				.key('required')
				.class('flex flex-col gap-3')
				.children(
					title(intl.formatMessage(messages.requiredContent)),
					h.div
						.class(
							'card-shadow flex items-center justify-between gap-1.5 rounded-2xl bg-bg px-3 py-1.5 pr-1.5',
						)
						.children(
							h.div.class('grid grid-cols-[auto_1fr] items-center gap-1.5').children(
								Avatar(h, {
									key: 'required-icon',
									props: {
										src: requiredContent.icon ?? null,
										alt: '',
										size: '34px',
										raised: true,
										class: '!rounded-xl !shadow-none',
									},
								}),
								h.div
									.class('flex flex-col items-start overflow-hidden')
									.children(
										line(
											'required-name',
											'font-semibold',
											requiredContent.custom
												? intl.formatMessage(messages.customModpack)
												: requiredContent.name,
											requiredContent.name,
											requiredContent.href,
										),
										requiredContent.versionNumber !== '' &&
											line(
												'required-version',
												'font-medium',
												requiredContent.versionNumber,
												requiredContent.versionNumber,
												requiredContent.versionHref,
											),
									),
							),
							requiredContent.downloadUrl !== undefined &&
								Tooltip(h, {
									key: 'required-download',
									text: intl.formatMessage(messages.downloadModpack),
									trigger: ButtonFrame(h.a, { type: 'quiet', iconOnly: true, circular: true })
										.attrs({
											href: requiredContent.downloadUrl,
											target: '_blank',
											rel: 'noopener noreferrer',
											'aria-label': intl.formatMessage(messages.downloadModpack),
										})
										.children(DownloadIcon(h)),
								}),
						),
				),
		hasVersions &&
			h.section
				.key('versions')
				.class('flex flex-col gap-3')
				.children(
					title(intl.formatMessage(messages.minecraftJava)),
					h.div.class('flex flex-wrap gap-1.5').children(
						versions.map((version) =>
							TagItem(h)
								.key(`version-${version.label}`)
								.children(
									version.label,
									version.recommended && ` ${intl.formatMessage(messages.recommendedVersion)}`,
								),
						),
						loaders.map((loader) =>
							TagItem(h)
								.key(`loader-${loader}`)
								.class('border !border-solid border-surface-5')
								.style({ '--_color': `var(--color-platform-${loader})` })
								.children(
									getLoaderIcon(loader)?.(h),
									formatTag(intl.formatMessage, loader, 'loader'),
								),
						),
					),
				),
		(ping !== undefined || region) &&
			h.section
				.key('region')
				.class('flex flex-col gap-3')
				.children(
					title(intl.formatMessage(messages.region)),
					h.div
						.class('flex flex-wrap items-center gap-1.5')
						.children(
							showPing &&
								ServerPing(h, { intl, statusOnline, ...(ping === undefined ? {} : { ping }) }),
							region && ServerRegion(h, { intl, region }),
						),
				),
		languages.length > 0 &&
			h.section
				.key('languages')
				.class('flex flex-col gap-3')
				.children(
					title(intl.formatMessage(messages.languages)),
					h.div.class('flex flex-wrap gap-1.5').children(
						languages.map((language) =>
							TagItem(h)
								.key(`language-${language}`)
								.children(
									language in SERVER_LANGUAGES
										? intl.formatMessage(
												SERVER_LANGUAGES[language as keyof typeof SERVER_LANGUAGES],
											)
										: language,
								),
						),
					),
				),
	)
}
