import { ModLoader } from '@amberite/contracts/engine'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { commonMessages, formatProjectTypeSentence } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import type { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { loaderVersionLabel, offeredGameVersions } from '../playing/newInstance.ts'
import { serverGameVersions } from '../playing/versions.ts'

const messages = defineMessages({
	unsupportedLoader: {
		id: 'instances.content-install.unsupported-loader-tooltip',
		defaultMessage: 'This project does not support this loader.',
	},
	loader: { id: 'creation-flow.modal.custom-setup.loader.label', defaultMessage: 'Loader' },
	lockedLoader: {
		id: 'creation-flow.modal.custom-setup.content-loader.locked',
		defaultMessage: 'This {projectType} is only available for {loader}',
	},
	contentLoader: {
		id: 'creation-flow.modal.custom-setup.content-loader.label',
		defaultMessage: 'Content loader',
	},
	noVersions: { id: 'label.no-versions-available', defaultMessage: 'No versions available' },
	searchGameVersion: {
		id: 'input.search-game-version.placeholder',
		defaultMessage: 'Search game version...',
	},
	loaderVersion: {
		id: 'creation-flow.modal.custom-setup.loader-version.label',
		defaultMessage: 'Loader version',
	},
	searchLoaderVersion: {
		id: 'creation-flow.modal.custom-setup.loader-version.search-placeholder',
		defaultMessage: 'Search loader version...',
	},
	buildNumber: {
		id: 'creation-flow.modal.custom-setup.build-number.label',
		defaultMessage: 'Build number',
	},
	searchBuildNumber: {
		id: 'creation-flow.modal.custom-setup.build-number.search-placeholder',
		defaultMessage: 'Search build number...',
	},
	stable: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.stable',
		defaultMessage: 'Stable',
	},
	latest: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.latest',
		defaultMessage: 'Latest',
	},
	other: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.other',
		defaultMessage: 'Other',
	},
	noStable: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.none',
		defaultMessage: 'No such versions available',
	},
})

const LoaderVersionType = Schema.Literals(['stable', 'latest', 'other'])

/** What the custom setup step has picked so far. */
export const LoaderChoice = Schema.Struct({
	loader: ModLoader,
	/** Null picks the newest offered. */
	gameVersion: Schema.NullOr(Schema.String),
	snapshots: Schema.Boolean,
	loaderVersionType: LoaderVersionType,
	/** Null picks the newest, for "Other". */
	loaderVersionId: Schema.NullOr(Schema.String),
})
export type LoaderChoice = typeof LoaderChoice.Type

export const freshChoice = (loader: ModLoader): LoaderChoice => ({
	loader,
	gameVersion: null,
	snapshots: false,
	loaderVersionType: 'stable',
	loaderVersionId: null,
})

/** What the choice is offered from: a parent's queries, and what the picked project runs on. */
interface Offer {
	readonly gameVersions: AsyncResult.AsyncResult<
		ReadonlyArray<{
			readonly version: string
			readonly versionType: string
			readonly date: Parameters<typeof serverGameVersions>[0][number]['date']
		}>,
		string
	>
	readonly loaderGameVersions: AsyncResult.AsyncResult<ReadonlyArray<string>, string>
	/** The only game versions the picked project runs on; empty for any. */
	readonly projectVersions: ReadonlyArray<string>
	readonly server: boolean
}

type LoaderVersions = AsyncResult.AsyncResult<
	ReadonlyArray<{
		readonly id: string
		readonly stable: boolean
		readonly channel?: 'ALPHA' | 'BETA' | undefined
	}>,
	string
>

/** The list a failed load left as it was last read, if it ever was. */
const held = <A>(result: AsyncResult.AsyncResult<A, string>) =>
	AsyncResult.getOrElse(result, () => undefined)

/** Why there is nothing to pick from, when one of `lists` did not load. */
export const unreadVersions = <M>(
	h: Html.H<M>,
	...lists: ReadonlyArray<AsyncResult.AsyncResult<unknown, string>>
) => {
	const failed = lists.filter(AsyncResult.isFailure).find((list) => held(list) === undefined)
	return (
		failed !== undefined &&
		h.p.attr('role', 'alert').class('m-0 text-sm text-red').children(causeMessage(failed.cause))
	)
}

/** The game versions on offer, newest first. `undefined` while they load. */
const offered = (choice: LoaderChoice, offer: Offer) => {
	const all = held(offer.gameVersions)
	if (all === undefined) return undefined
	const { projectVersions } = offer
	const onlySnapshots =
		projectVersions.length > 0 &&
		!all.some((each) => each.versionType === 'release' && projectVersions.includes(each.version))
	const ofLoader = held(offer.loaderGameVersions)
	const versions = offeredGameVersions(
		offer.server ? serverGameVersions(all) : all,
		choice.loader === 'vanilla' ? 'any' : ofLoader && new Set(ofLoader),
		choice.snapshots || onlySnapshots,
	)
	return projectVersions.length === 0
		? versions
		: versions?.filter((version) => projectVersions.includes(version))
}

/** The game version in effect, or `undefined` while there is none. */
export const pickedGameVersion = (choice: LoaderChoice, offer: Offer) => {
	const versions = offered(choice, offer)
	if (versions === undefined) return undefined
	return choice.gameVersion !== null && versions.includes(choice.gameVersion)
		? choice.gameVersion
		: versions[0]
}

const listOf = (versions: LoaderVersions) => held(versions) ?? []

/** The version type in effect: "Stable" gives way to "Latest" when none is stable. */
const effectiveType = (choice: LoaderChoice, versions: LoaderVersions) =>
	choice.loaderVersionType === 'stable' && !listOf(versions).some(({ stable }) => stable)
		? 'latest'
		: choice.loaderVersionType

/** What `CreateInstance` takes as the loader version, which it finds "stable" and "latest" for. */
export const loaderVersionArg = (choice: LoaderChoice, versions: LoaderVersions) => {
	if (choice.loader === 'vanilla') return null
	const type = effectiveType(choice, versions)
	if (type !== 'other') return type
	const list = listOf(versions)
	return list.find(({ id }) => id === choice.loaderVersionId)?.id ?? list[0]?.id ?? 'latest'
}

/** The very version the choice means, or null for vanilla and while they load. */
export const loaderVersionId = (choice: LoaderChoice, versions: LoaderVersions) => {
	if (choice.loader === 'vanilla') return null
	const list = listOf(versions)
	const picked = list.find(({ id }) => id === choice.loaderVersionId)?.id
	const newest = list[0]?.id ?? null
	// Paper's builds have no Stable or Latest to pick.
	const type = choice.loader === 'paper' ? 'other' : effectiveType(choice, versions)
	if (type === 'other') return picked ?? newest
	return type === 'stable' ? (list.find((each) => each.stable)?.id ?? newest) : newest
}

const label = <M>(h: Html.H<M>, text: string) =>
	h.span.class('font-semibold text-contrast').children(text)

/** The step's game version picker, which a vanilla server has with its world settings. */
export const GameVersionField = <M>(
	h: Html.H<M>,
	{
		intl,
		choice,
		offer,
		onChange,
	}: {
		readonly intl: VIntl
		readonly choice: LoaderChoice
		readonly offer: Offer
		readonly onChange: (choice: LoaderChoice) => M
	},
) => {
	const t = intl.formatMessage
	const versions = offered(choice, offer)
	const unread = unreadVersions(
		h,
		offer.gameVersions,
		...(choice.loader === 'vanilla' ? [] : [offer.loaderGameVersions]),
	)
	return h.div.class('flex flex-col gap-2').children(
		label(h, t(commonMessages.gameVersionLabel)),
		h.div.class('max-w-72').children(
			SearchableCombobox(h, {
				key: 'game-version',
				props: {
					options: (versions ?? []).map((id) => ({ value: id, label: id })),
					value: pickedGameVersion(choice, offer) ?? null,
					placeholder: t(messages.searchGameVersion),
					emptyLabel: t(
						versions === undefined && unread === false
							? commonMessages.loadingLabel
							: messages.noVersions,
					),
					footer: {
						label: t(
							choice.snapshots
								? commonMessages.hideSnapshotsButton
								: commonMessages.showAllVersionsButton,
						),
						on: choice.snapshots,
					},
				},
				onEmit: {
					Selected: ({ value }) =>
						onChange({ ...choice, gameVersion: value, loaderVersionId: null }),
					FooterClicked: () => onChange({ ...choice, snapshots: !choice.snapshots }),
				},
			}),
		),
		unread,
	)
}

/**
 * The custom setup step of a new instance and of a server: its loader, game version and loader
 * version. `loaders` are listed, and those not in `supported` are off. One that is alone leaves
 * nothing to pick, and says so of the project.
 */
export const LoaderFields = <M>(
	h: Html.H<M>,
	{
		intl,
		choice,
		offer,
		loaders,
		supported,
		projectType,
		loaderVersions,
		picksLoaderVersion = true,
		onChange,
	}: {
		readonly intl: VIntl
		readonly choice: LoaderChoice
		readonly offer: Offer
		readonly loaders: ReadonlyArray<ModLoader>
		readonly supported: ReadonlyArray<ModLoader>
		/** The type of the picked project. */
		readonly projectType?: string | undefined
		readonly loaderVersions: LoaderVersions
		/** False leaves the loader version to whoever makes it. */
		readonly picksLoaderVersion?: boolean
		readonly onChange: (choice: LoaderChoice) => M
	},
) => {
	const t = intl.formatMessage
	const list = listOf(loaderVersions)
	const type = effectiveType(choice, loaderVersions)
	const paper = choice.loader === 'paper'
	const loaderLabel = t(offer.server ? messages.contentLoader : messages.loader)
	const picker = () =>
		h.div
			.key('loader-version-id')
			.class('max-w-72')
			.children(
				SearchableCombobox(h, {
					props: {
						options: list.map(({ id, stable, channel }) => ({
							value: id,
							label: stable && !paper ? `${id} (stable)` : loaderVersionLabel(choice.loader, id),
							...(channel === undefined ? {} : { channel }),
						})),
						value: loaderVersionId(choice, loaderVersions),
						placeholder: t(paper ? messages.searchBuildNumber : messages.searchLoaderVersion),
						emptyLabel: t(
							AsyncResult.isInitial(loaderVersions)
								? commonMessages.loadingLabel
								: messages.noVersions,
						),
					},
					onEmit: {
						Selected: ({ value }) => onChange({ ...choice, loaderVersionId: value }),
						FooterClicked: () => undefined,
					},
				}),
			)
	return [
		h.div
			.key('loader')
			.class('flex flex-col gap-2')
			.children(
				label(h, loaderLabel),
				loaders.length === 1
					? HoverTip(h, {
							key: 'locked',
							text: t(messages.lockedLoader, {
								projectType: formatProjectTypeSentence(t, projectType),
								loader: formatLoaderLabel(choice.loader),
							}),
							labelled: false,
							trigger: h.span
								.class(
									'inline-flex h-9 w-fit cursor-default items-center gap-1.5 rounded-lg bg-button-bgSelected px-3.5 text-sm font-medium text-button-textSelected',
								)
								.children(
									LockIcon(h).attr('aria-hidden', 'true').class('size-4 shrink-0'),
									formatLoaderLabel(choice.loader),
								),
						})
					: SegmentedControl(h, {
							key: 'loaders',
							label: loaderLabel,
							items: loaders.map((loader) => ({
								value: loader,
								label: formatLoaderLabel(loader),
								disabled: !supported.includes(loader),
								tooltip: supported.includes(loader) ? undefined : t(messages.unsupportedLoader),
							})),
							value: choice.loader,
							onSelect: (loader) => onChange({ ...choice, loader, loaderVersionId: null }),
						}),
			),
		GameVersionField(h, { intl, choice, offer, onChange }),
		picksLoaderVersion &&
			choice.loader !== 'vanilla' &&
			Collapsible(h, {
				key: 'loader-version',
				props: {
					collapsed: pickedGameVersion(choice, offer) === undefined,
					overflowVisible: true,
				},
				slots: {
					body: h.div.class('flex flex-col gap-2').children(
						label(h, t(paper ? messages.buildNumber : messages.loaderVersion)),
						!paper &&
							SegmentedControl(h, {
								label: t(messages.loaderVersion),
								items: LoaderVersionType.literals.map((each) => {
									const unavailable = each === 'stable' && !list.some(({ stable }) => stable)
									return {
										value: each,
										label: t(messages[each]),
										disabled: unavailable,
										tooltip: unavailable ? t(messages.noStable) : undefined,
									}
								}),
								value: type,
								// "Other" starts on the version that was in effect.
								onSelect: (loaderVersionType) =>
									onChange({
										...choice,
										loaderVersionType,
										loaderVersionId: loaderVersionId(choice, loaderVersions),
									}),
							}),
						(paper || type === 'other') && picker(),
						unreadVersions(h, loaderVersions),
					),
				},
			}),
	]
}
