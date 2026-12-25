import {
	defineMessage,
	defineMessages,
	type MessageDescriptor,
	type VIntl,
} from '../../composables/i18n.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import type { Html } from 'effect/ui/html'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import StaffBadge from '@modrinth/assets/icons/badges/staff.svg?view'
import ModeratorBadge from '@modrinth/assets/icons/badges/moderator.svg?view'
import AlphaBadge from '@modrinth/assets/icons/badges/alpha.svg?view'
import BetaBadge from '@modrinth/assets/icons/badges/beta.svg?view'
import PlusBadge from '@modrinth/assets/icons/badges/plus.svg?view'
import EarlyModpackBadge from '@modrinth/assets/icons/badges/early-modpack.svg?view'
import EarlyResourcepackBadge from '@modrinth/assets/icons/badges/early-resourcepack.svg?view'
import EarlyPluginBadge from '@modrinth/assets/icons/badges/early-plugin.svg?view'
import EarlyDatapackBadge from '@modrinth/assets/icons/badges/early-datapack.svg?view'
import EarlyShadersBadge from '@modrinth/assets/icons/badges/early-shaders.svg?view'
import EarlyServersBadge from '@modrinth/assets/icons/badges/early-servers.svg?view'
import EarlyHostingBadge from '@modrinth/assets/icons/badges/early-hosting.svg?view'
import Downloads1mBadge from '@modrinth/assets/icons/badges/downloads-1m.svg?view'
import Downloads10mBadge from '@modrinth/assets/icons/badges/downloads-10m.svg?view'
import Downloads25mBadge from '@modrinth/assets/icons/badges/downloads-25m.svg?view'
import Downloads50mBadge from '@modrinth/assets/icons/badges/downloads-50m.svg?view'
import Downloads100mBadge from '@modrinth/assets/icons/badges/downloads-100m.svg?view'
import Downloads250mBadge from '@modrinth/assets/icons/badges/downloads-250m.svg?view'
import Downloads500mBadge from '@modrinth/assets/icons/badges/downloads-500m.svg?view'

import type { Icon } from '../../icons/Icon.ts'

/** The badge bits a user was given by hand. */
const BITS = {
	MIDAS: 1 << 0,
	EARLY_MODPACK_ADOPTER: 1 << 1,
	EARLY_RESPACK_ADOPTER: 1 << 2,
	EARLY_PLUGIN_ADOPTER: 1 << 3,
	ALPHA_TESTER: 1 << 4,
}

type EarlyAdopterProjectType =
	| 'modpack'
	| 'resourcepack'
	| 'plugin'
	| 'datapack'
	| 'shader'
	| 'server'

export type UserBadgeFacts = {
	readonly role: string
	readonly badges: number
	readonly downloads: number
	/** Epoch milliseconds. */
	readonly joinedAt: number
	readonly earliestProjectByType: Partial<Record<EarlyAdopterProjectType, number>>
}

type Criterion = (facts: UserBadgeFacts) => boolean

const role =
	(value: string): Criterion =>
	(facts) =>
		facts.role === value
const bit =
	(flag: number): Criterion =>
	(facts) =>
		(facts.badges & flag) !== 0
const joined =
	(cutoff: string): Criterion =>
	(facts) =>
		facts.joinedAt < Date.parse(cutoff)
const early =
	(type: EarlyAdopterProjectType, cutoff: string): Criterion =>
	(facts) => {
		const date = facts.earliestProjectByType[type]
		return date !== undefined && date < Date.parse(cutoff)
	}
const { MIDAS, EARLY_MODPACK_ADOPTER, EARLY_RESPACK_ADOPTER, EARLY_PLUGIN_ADOPTER, ALPHA_TESTER } =
	BITS

type Badge = {
	readonly icon: Icon
	readonly name: MessageDescriptor
	readonly about: ReadonlyArray<MessageDescriptor>
	/** The badge applies when any one matches. */
	readonly criteria: ReadonlyArray<Criterion>
	readonly link?: { readonly href: string; readonly message: MessageDescriptor }
}

const BADGES: ReadonlyArray<Badge> = [
	{
		icon: StaffBadge,
		name: defineMessage({ id: 'user.profile.badge.staff.name', defaultMessage: 'Modrinth Team' }),
		about: [
			defineMessage({
				id: 'user.profile.badge.staff.about.1',
				defaultMessage: 'This user works for Modrinth.',
			}),
		],
		criteria: [role('admin'), role('moderator')],
	},
	{
		icon: ModeratorBadge,
		name: defineMessage({
			id: 'user.profile.badge.moderator.name',
			defaultMessage: 'Content Moderator',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.moderator.about.1',
				defaultMessage: 'This user works for Modrinth as a Content Moderator.',
			}),
			defineMessage({
				id: 'user.profile.badge.moderator.about.2',
				defaultMessage:
					'Content Moderators on Modrinth review projects, handle reports, and help keep Modrinth safe.',
			}),
		],
		criteria: [role('moderator')],
	},
	{
		icon: AlphaBadge,
		name: defineMessage({ id: 'user.profile.badge.alpha.name', defaultMessage: 'Alpha Tester' }),
		about: [
			defineMessage({
				id: 'user.profile.badge.alpha.about.1',
				defaultMessage:
					'This user has been around since Modrinth Alpha, which ended in November 2020.',
			}),
		],
		criteria: [bit(ALPHA_TESTER), joined('2020-11-30T08:00:00.000Z')],
	},
	{
		icon: BetaBadge,
		name: defineMessage({ id: 'user.profile.badge.beta.name', defaultMessage: 'Beta Tester' }),
		about: [
			defineMessage({
				id: 'user.profile.badge.beta.about.1',
				defaultMessage:
					'This user has been around since Modrinth Beta, which ended in February 2022.',
			}),
		],
		criteria: [joined('2022-02-27T08:00:00.000Z')],
		link: {
			href: 'https://modrinth.com/news/article/modrinth-beta/',
			message: defineMessage({
				id: 'user.profile.badge.beta.link',
				defaultMessage: 'Click to read about the launch of Modrinth Beta.',
			}),
		},
	},
	{
		icon: PlusBadge,
		name: defineMessage({ id: 'user.profile.badge.plus.name', defaultMessage: 'Modrinth+ Member' }),
		about: [
			defineMessage({
				id: 'user.profile.badge.plus.about.1',
				defaultMessage:
					'This user is going the extra mile to support Modrinth and the creators on the platform.',
			}),
		],
		criteria: [bit(MIDAS)],
		link: {
			href: 'https://modrinth.com/plus',
			message: defineMessage({
				id: 'user.profile.badge.plus.link',
				defaultMessage: 'Click to learn more about how you can become a member.',
			}),
		},
	},
	{
		icon: EarlyModpackBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-modpack-adopter.name',
			defaultMessage: 'Early Modpack Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-modpack-adopter.about.1',
				defaultMessage:
					'This user helped us test Modpack projects on Modrinth before we launched them in May 2022.',
			}),
		],
		criteria: [early('modpack', '2022-05-23T00:57:00.000Z'), bit(EARLY_MODPACK_ADOPTER)],
	},
	{
		icon: EarlyResourcepackBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-resourcepack-adopter.name',
			defaultMessage: 'Early Resource Pack Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-resourcepack-adopter.about.1',
				defaultMessage:
					'This user helped us test Resource Pack projects on Modrinth before we launched them in August 2022.',
			}),
		],
		criteria: [early('resourcepack', '2022-08-27T23:03:00.000Z'), bit(EARLY_RESPACK_ADOPTER)],
	},
	{
		icon: EarlyPluginBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-plugin-adopter.name',
			defaultMessage: 'Early Plugin Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-plugin-adopter.about.1',
				defaultMessage:
					'This user helped us test Plugin projects on Modrinth before we launched them in August 2022.',
			}),
		],
		criteria: [early('plugin', '2022-08-27T23:03:00.000Z'), bit(EARLY_PLUGIN_ADOPTER)],
	},
	{
		icon: EarlyDatapackBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-datapack-adopter.name',
			defaultMessage: 'Early Data Pack Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-datapack-adopter.about.1',
				defaultMessage:
					'This user helped us test Data Pack projects on Modrinth before we launched them in January 2023.',
			}),
		],
		criteria: [early('datapack', '2023-01-08T02:00:00.000Z')],
	},
	{
		icon: EarlyShadersBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-shader-adopter.name',
			defaultMessage: 'Early Shader Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-shader-adopter.about.1',
				defaultMessage:
					'This user helped us test Shader projects on Modrinth before we launched them in January 2023.',
			}),
		],
		criteria: [early('shader', '2023-01-08T02:00:00.000Z')],
	},
	{
		icon: EarlyServersBadge,
		name: defineMessage({
			id: 'user.profile.badge.early-server-adopter.name',
			defaultMessage: 'Early Server Adopter',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.early-server-adopter.about.1',
				defaultMessage:
					'This user helped us test Server projects on Modrinth before we launched them in March 2026.',
			}),
		],
		criteria: [early('server', '2026-03-04T01:33:00.000Z')],
	},
	{
		icon: EarlyHostingBadge,
		name: defineMessage({
			id: 'user.profile.badge.hosting-alpha.name',
			defaultMessage: 'Modrinth Hosting Alpha Tester',
		}),
		about: [
			defineMessage({
				id: 'user.profile.badge.hosting-alpha.about.1',
				defaultMessage:
					'This user participated in a closed alpha test of Modrinth Hosting before we launched Modrinth Hosting Beta in November 2024.',
			}),
		],
		criteria: [],
	},
]

const DOWNLOAD_BADGES = [
	{ icon: Downloads500mBadge, threshold: 500000000 },
	{ icon: Downloads250mBadge, threshold: 250000000 },
	{ icon: Downloads100mBadge, threshold: 100000000 },
	{ icon: Downloads50mBadge, threshold: 50000000 },
	{ icon: Downloads25mBadge, threshold: 25000000 },
	{ icon: Downloads10mBadge, threshold: 10000000 },
	{ icon: Downloads1mBadge, threshold: 1000000 },
]

const messages = defineMessages({
	title: { id: 'profile.label.badges', defaultMessage: 'Badges' },
	downloadsBadgeName: {
		id: 'user.profile.badge.downloads.name',
		defaultMessage: '{download_sum} Downloads',
	},
	downloadsBadgeAbout1: {
		id: 'user.profile.badge.downloads.about.1',
		defaultMessage: "This user's projects have collectively achieved {download_sum} downloads.",
	},
})

/** One badge: its icon, with what it is and how it was earned in a tooltip. */
const badge = <M>(
	h: Html.H<M>,
	intl: VIntl,
	{
		icon,
		name,
		about,
		values,
		link,
	}: {
		readonly icon: Icon
		readonly name: MessageDescriptor
		readonly about: ReadonlyArray<MessageDescriptor>
		readonly values?: Record<string, string | number>
		readonly link?: Badge['link']
	},
) => {
	const title = intl.formatMessage(name, values)
	const face = icon(h).class('size-full p-0.5')
	return Tooltip(h, {
		key: name.id,
		text: title,
		content: h.div.class('flex max-w-[22rem] flex-col gap-0.5 leading-tight').children(
			h.span.class('mb-1 text-contrast').children(title),
			about.map((message) =>
				h.span.key(message.id).class('text-primary').children(intl.formatMessage(message, values)),
			),
			link !== undefined &&
				h.span
					.class('text-xs text-secondary opacity-80')
					.children(
						`${intl.formatMessage(link.message, values)} `,
						ExternalIcon(h).attr('aria-hidden', 'true'),
					),
		),
		trigger:
			link === undefined
				? h.button
						.attrs({ type: 'button', 'aria-label': title })
						.class('flex rounded-2xl border-0 bg-transparent p-0')
						.children(face)
				: h.a
						.attr('href', link.href)
						.attrs({ target: '_blank', 'aria-label': title })
						.class('flex rounded-2xl hover:bg-surface-4 focus:bg-surface-4')
						.children(face),
	})
}

/**
 * The badges a user earned, for a profile's sidebar: from their role, the bits
 * they were given, when they joined and when they first published each kind of project, plus
 * the largest download milestone.
 */
export const UserBadges = <M>(
	h: Html.H<M>,
	{
		intl,
		facts,
		class: extra,
	}: { readonly intl: VIntl; readonly facts: UserBadgeFacts; readonly class?: string },
) => {
	const earned = BADGES.filter((each) => each.criteria.some((criterion) => criterion(facts)))
	const downloads = DOWNLOAD_BADGES.find((each) => facts.downloads >= each.threshold)
	if (earned.length === 0 && downloads === undefined) return null
	const sum =
		downloads === undefined ? '' : new Intl.NumberFormat(intl.locale).format(downloads.threshold)
	return h.div.class('flex flex-col gap-3', extra).children(
		h.h2
			.class('m-0 text-lg font-semibold leading-none text-contrast')
			.children(intl.formatMessage(messages.title)),
		h.div.class('grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-2').children(
			earned.map((each) => badge(h, intl, each)),
			downloads !== undefined &&
				badge(h, intl, {
					icon: downloads.icon,
					name: messages.downloadsBadgeName,
					about: [messages.downloadsBadgeAbout1],
					values: { download_sum: sum },
				}),
		),
	)
}
