import USDCColorIcon from '@modrinth/assets/external/color/usdc.svg?view'
import DiscordIcon from '@modrinth/assets/external/discord.svg?view'
import GithubIcon from '@modrinth/assets/external/github.svg?view'
import PayPalIcon from '@modrinth/assets/external/paypal.svg?view'
import PolygonIcon from '@modrinth/assets/external/polygon.svg?view'
import ArchiveIcon from '@modrinth/assets/icons/archive.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import BracesIcon from '@modrinth/assets/icons/braces.svg?view'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import CardIcon from '@modrinth/assets/icons/card.svg?view'
import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import CurrencyIcon from '@modrinth/assets/icons/currency.svg?view'
import FileArchiveIcon from '@modrinth/assets/icons/file-archive.svg?view'
import FileCodeIcon from '@modrinth/assets/icons/file-code.svg?view'
import FileImageIcon from '@modrinth/assets/icons/file-image.svg?view'
import FileTextIcon from '@modrinth/assets/icons/file-text.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import GlassesIcon from '@modrinth/assets/icons/glasses.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import PackageOpenIcon from '@modrinth/assets/icons/package-open.svg?view'
import PaintbrushIcon from '@modrinth/assets/icons/paintbrush.svg?view'
import PlugIcon from '@modrinth/assets/icons/plug.svg?view'
import ScaleIcon from '@modrinth/assets/icons/scale.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UnknownIcon from '@modrinth/assets/icons/unknown.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import XCircleIcon from '@modrinth/assets/icons/x-circle.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'

import type { Icon } from '../icons/Icon.ts'
import {
	FILE_ARCHIVE_EXTENSIONS,
	FILE_CODE_EXTENSIONS,
	FILE_IMAGE_EXTENSIONS,
	FILE_TEXT_EXTENSIONS,
} from './file-extensions.ts'

export type ProjectType =
	| 'mod'
	| 'modpack'
	| 'resourcepack'
	| 'shader'
	| 'plugin'
	| 'datapack'
	| 'project'

export type ProjectStatus =
	| 'approved'
	| 'archived'
	| 'unlisted'
	| 'private'
	| 'scheduled'
	| 'draft'
	| 'processing'
	| 'rejected'
	| 'withheld'
	| 'unknown'

export const PROJECT_TYPE_ICONS: Record<string, Icon> = {
	mod: BoxIcon,
	modpack: PackageOpenIcon,
	resourcepack: PaintbrushIcon,
	shader: GlassesIcon,
	plugin: PlugIcon,
	datapack: BracesIcon,
	project: BoxIcon,
	minecraft_java_server: ServerIcon,
}

export const PAYMENT_METHOD_ICONS: Record<string, Icon> = {
	card: CardIcon,
	cashapp: CurrencyIcon,
	paypal: PayPalIcon,
}

export const SOCIAL_PLATFORM_ICONS: Record<string, Icon> = {
	discord: DiscordIcon,
	github: GithubIcon,
}

export const SEVERITY_ICONS: Record<string, Icon> = {
	info: InfoIcon,
	warning: IssuesIcon,
	error: XCircleIcon,
	critical: XCircleIcon,
	success: CheckCircleIcon,
	moderation: ScaleIcon,
	'circle-warning': CircleAlertIcon,
}

export const PROJECT_STATUS_ICONS: Record<ProjectStatus, Icon> = {
	approved: GlobeIcon,
	unlisted: LinkIcon,
	withheld: LinkIcon,
	private: LockIcon,
	scheduled: CalendarIcon,
	draft: FileTextIcon,
	archived: ArchiveIcon,
	rejected: XIcon,
	processing: UpdatedIcon,
	unknown: UnknownIcon,
}

export type BadgeColor = 'red' | 'orange' | 'green' | 'blue' | 'purple' | 'gray'

export const PROJECT_STATUS_COLORS: Record<ProjectStatus, BadgeColor> = {
	approved: 'blue',
	unlisted: 'purple',
	withheld: 'red',
	private: 'gray',
	scheduled: 'orange',
	draft: 'gray',
	archived: 'gray',
	rejected: 'red',
	processing: 'orange',
	unknown: 'gray',
}

export const DIRECTORY_ICONS: Record<string, Icon> = {
	config: FolderOpenIcon,
	world: FolderOpenIcon,
	resourcepacks: PaintbrushIcon,
	_default: FolderOpenIcon,
}

const CURRENCY_CONFIG: Record<string, { readonly icon: Icon; readonly color: string }> = {
	usdc: { icon: USDCColorIcon, color: 'text-blue' },
}

const BLOCKCHAIN_CONFIG: Record<string, { readonly icon: Icon; readonly color: string }> = {
	polygon: { icon: PolygonIcon, color: 'text-purple' },
}

export function getProjectTypeIcon(projectType: ProjectType | 'server'): Icon {
	return PROJECT_TYPE_ICONS[projectType] ?? BoxIcon
}

export function getPaymentMethodIcon(method: string): Icon {
	return PAYMENT_METHOD_ICONS[method] ?? UnknownIcon
}

export function getSocialPlatformIcon(platform: string): Icon {
	return SOCIAL_PLATFORM_ICONS[platform.toLowerCase()] ?? UnknownIcon
}

export function getSeverityIcon(severity: string): Icon {
	return SEVERITY_ICONS[severity] ?? InfoIcon
}

export function getProjectStatusIcon(status: ProjectStatus): Icon {
	return PROJECT_STATUS_ICONS[status] ?? UnknownIcon
}

export function getProjectStatusColor(status: ProjectStatus): BadgeColor {
	return PROJECT_STATUS_COLORS[status] ?? 'gray'
}

export function getDirectoryIcon(name: string): Icon {
	return DIRECTORY_ICONS[name.toLowerCase()] ?? FolderOpenIcon
}

export function getFileExtensionIcon(extension: string): Icon {
	const ext = extension.toLowerCase()

	if ((FILE_CODE_EXTENSIONS as readonly string[]).includes(ext)) {
		return FileCodeIcon
	}
	if ((FILE_TEXT_EXTENSIONS as readonly string[]).includes(ext)) {
		return FileTextIcon
	}
	if ((FILE_IMAGE_EXTENSIONS as readonly string[]).includes(ext)) {
		return FileImageIcon
	}
	if ((FILE_ARCHIVE_EXTENSIONS as readonly string[]).includes(ext)) {
		return FileArchiveIcon
	}

	return FileIcon
}

export function getFileIcon(fileName: string): Icon {
	const extension = fileName.split('.').pop()?.toLowerCase() || ''
	return getFileExtensionIcon(extension)
}

export function getCurrencyIcon(currency: string): Icon | null {
	const lower = currency.toLowerCase()
	const entry = Object.entries(CURRENCY_CONFIG).find(([key]) => lower.includes(key))
	return entry ? entry[1].icon : null
}

export function getCurrencyColor(currency: string): string {
	const lower = currency.toLowerCase()
	const entry = Object.entries(CURRENCY_CONFIG).find(([key]) => lower.includes(key))
	return entry ? entry[1].color : 'text-contrast'
}

export function getBlockchainIcon(blockchain: string): Icon | null {
	const lower = blockchain.toLowerCase()
	const entry = Object.entries(BLOCKCHAIN_CONFIG).find(([key]) => lower.includes(key))
	return entry ? entry[1].icon : null
}

export function getBlockchainColor(blockchain: string): string {
	const lower = blockchain.toLowerCase()
	const entry = Object.entries(BLOCKCHAIN_CONFIG).find(([key]) => lower.includes(key))
	return entry ? entry[1].color : 'text-contrast'
}
