import { ModLoader } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { AutoLink } from '@amberite/ui/components/base/AutoLink'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HammerIcon from '@modrinth/assets/icons/hammer.svg?view'
import PencilIcon from '@modrinth/assets/icons/pencil.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { unreadVersions } from '../creation/LoaderFields.ts'
import { AppRoute } from '../routes.ts'
import {
	loaderVersionLabel,
	newInstanceLoaders,
	offeredGameVersions,
	serverLoaders,
} from '../playing/newInstance.ts'
import {
	GameVersions,
	LoaderGameVersions,
	LoaderVersions,
	serverGameVersions,
} from '../playing/versions.ts'
import { ConfirmInstallation, InstallationAction } from './ConfirmInstallation.ts'
import { ContentChange, IncompatibleContentModal } from './IncompatibleContentModal.ts'
import { Installed } from './InlineBackup.ts'

const messages = defineMessages({
	linked: {
		id: 'installation-settings.linked-instance.title',
		defaultMessage: 'Linked {projectType}',
	},
	reinstallTitle: {
		id: 'installation-settings.reinstall-modpack.title',
		defaultMessage: 'Reinstall modpack',
	},
	reinstallDescription: {
		id: 'installation-settings.reinstall-modpack.description',
		defaultMessage:
			'Reinstalling the modpack resets the {type} content to its original state, removing any mods or content you have added.',
	},
	reinstallServerDescription: {
		id: 'installation-settings.reinstall-modpack.description.server',
		defaultMessage:
			'Installs the modpack again from its file. Mods and files you added or edited stay, unless the new pack changed them.',
	},
	edit: {
		id: 'installation-settings.edit-installation.title',
		defaultMessage: 'Edit installation',
	},
	unlinkDescription: {
		id: 'installation-settings.unlink.description',
		defaultMessage:
			"Unlinking permanently disconnects this {type} from the {projectType} project, allowing you to change the loader and Minecraft version, but you won't receive future updates.",
	},
	unlinkInstanceTitle: {
		id: 'installation-settings.unlink-instance.title',
		defaultMessage: 'Unlink from instance',
	},
	unlinkInstanceButton: {
		id: 'installation-settings.unlink-instance.button',
		defaultMessage: 'Unlink instance',
	},
	unlinkInstanceDescription: {
		id: 'installation-settings.unlink-instance.description',
		defaultMessage:
			'Unlinking stops this server from following the instance. Its content stays on the server and you can change the loader and Minecraft version, but pushes from the instance no longer reach it.',
	},
	unlink: { id: 'installation-settings.unlink', defaultMessage: 'Unlink' },
	repairInstance: {
		id: 'installation-settings.repair.instance-title',
		defaultMessage: 'Repair instance',
	},
	repairInstanceDescription: {
		id: 'installation-settings.repair.instance-description',
		defaultMessage:
			'Reinstalls Minecraft dependencies and checks for corruption. This may resolve issues if your game is not launching due to launcher-related errors.',
	},
	repairServer: {
		id: 'installation-settings.repair.server-title',
		defaultMessage: 'Repair server',
	},
	repairServerDescription: {
		id: 'installation-settings.repair.server-description',
		defaultMessage:
			'Reinstalls the loader and Minecraft dependencies without deleting your content. This may resolve issues if your server is not starting correctly.',
	},
	repairServerPackDescription: {
		id: 'installation-settings.repair.server-pack-description',
		defaultMessage:
			"Puts all of the modpack's files back, also the ones you edited. Mods and files you added stay.",
	},
	editWarningInstance: {
		id: 'installation-settings.edit.warning-instance',
		defaultMessage:
			"We don't recommend editing your installation settings after installing content. If you want to edit them, be cautious as it may cause issues.",
	},
	editWarningServer: {
		id: 'installation-settings.edit.warning-server',
		defaultMessage:
			"We don't recommend editing your installation settings after installing content. If you want to edit them reset your server.",
	},
	serverProject: {
		id: 'installation-settings.linked.server-project',
		defaultMessage: 'server project',
	},
	modpack: { id: 'installation-settings.linked.modpack', defaultMessage: 'modpack' },
	server: { id: 'installation-settings.type.server', defaultMessage: 'server' },
	instance: { id: 'installation-settings.type.instance', defaultMessage: 'instance' },
	instances: { id: 'installation-settings.type.instance-possessive', defaultMessage: "instance's" },
	loaderVersion: { id: 'installation-settings.loader-version', defaultMessage: '{loader} version' },
	saving: { id: 'installation-settings.saving', defaultMessage: 'Saving...' },
	reinstalling: {
		id: 'installation-settings.reinstalling-modpack',
		defaultMessage: 'Reinstalling modpack',
	},
	selectPlatform: {
		id: 'installation-settings.aria.select-platform',
		defaultMessage: 'Select platform',
	},
	managedHeader: {
		id: 'content.shared-instance.warning-header',
		defaultMessage: 'This is part of the shared instance',
	},
	managedBody: {
		id: 'content.shared-instance.change-version-body',
		defaultMessage:
			'Changing the version only changes your local copy. Future shared instance updates may restore or change it again.',
	},
})

/** What an instance or a server was installed from. */
export const InstalledPack = Schema.Struct({
	/**
	 * `modrinth` has versions to change to, `file` is a `.mrpack` picked again, `instance` is the App
	 * instance a server follows, `project` a server project, and `shared` a shared instance someone
	 * else owns. The last two may have a modpack to show.
	 */
	kind: Schema.Literals(['modrinth', 'file', 'instance', 'project', 'shared']),
	/** Null without a modpack to show. */
	title: Schema.NullOr(Schema.String),
	iconUrl: Schema.NullOr(Schema.String),
	link: Schema.NullOr(Schema.String),
	filename: Schema.NullOr(Schema.String),
	versionNumber: Schema.NullOr(Schema.String),
	owner: Schema.NullOr(
		Schema.Struct({
			id: Schema.String,
			name: Schema.String,
			iconUrl: Schema.NullOr(Schema.String),
			type: Schema.Literals(['user', 'organization']),
		}),
	),
})
export type InstalledPack = typeof InstalledPack.Type

/** A loader and the versions to install. */
export const Installation = Schema.Struct({
	loader: ModLoader,
	gameVersion: Schema.String,
	/** Null for vanilla, and for the newest one while it loads. */
	loaderVersion: Schema.NullOr(Schema.String),
})
export type Installation = typeof Installation.Type

/** The installation an edit picks, before it saves. A null loader version is the newest. */
const Draft = Schema.Struct({ ...Installation.fields, snapshots: Schema.Boolean })

const Message = UiSchema.TaggedEnum({
	Edited: { draft: Schema.NullOr(Draft) },
	ClickedSave: { installation: Installation },
	PickedContentChange: { change: ContentChange },
	ClickedReset: {},
	CancelledContentChange: {},
	Asked: { action: InstallationAction, shift: Schema.Boolean },
	Confirmed: { action: InstallationAction },
	CancelledAction: {},
	ClickedChangeVersion: {},
})
type Message = typeof Message.Type

const InstallationSettingsEvents = UiSchema.TaggedEnum({
	/** `content` says what to turn off first, on a server. */
	Saved: { installation: Installation, content: ContentChange },
	Repaired: {},
	Reinstalled: {},
	Unlinked: {},
	/** The parent offers the pack's versions, or a file. */
	ChangeVersion: {},
	/** A server's owner would rather start over than change its loader. */
	Reset: {},
})

/**
 * The Installation page of an instance's and a server's settings: what is installed, the modpack it
 * came from, changing its versions, repairing and unlinking it. It asks before each change, which
 * the parent makes; `extra` goes at the end.
 */
export const InstallationSettings = Html.component({
	name: 'InstallationSettings',
	props: Schema.Struct({
		of: Installed,
		/** Null fields on a server nothing was installed on. */
		installed: Schema.Struct({
			loader: Schema.NullOr(ModLoader),
			gameVersion: Schema.NullOr(Schema.String),
			loaderVersion: Schema.NullOr(Schema.String),
		}),
		pack: Schema.NullOr(InstalledPack),
		/** The pack is still looked up. */
		loading: Schema.Boolean,
		/** A member's copy of a shared instance, which its owner's updates change. */
		managed: Schema.Boolean,
		/** Something else is changing it. */
		busy: Schema.Boolean,
		busyMessage: Schema.NullOr(Schema.String),
		/** Repairs and unlinks without asking, as the user's settings say. */
		skipWarnings: Schema.optional(Schema.Boolean),
		/** The change the parent is making now. */
		running: Schema.NullOr(Schema.Literals(['save', 'repair', 'reinstall', 'unlink'])),
	}),
	model: Schema.Struct({
		draft: Schema.NullOr(Draft),
		/** The install that waits for what to do with content it may break. */
		pending: Schema.NullOr(
			Schema.Struct({
				installation: Installation,
				variant: Schema.Literals(['loader-change', 'game-version-change']),
			}),
		),
		asking: Schema.NullOr(InstallationAction),
	}),
	message: Message,
	events: InstallationSettingsEvents,
	slots: ['extra'],
	reads: { intl: I18n },
	queries: {
		gameVersions: {
			query: GameVersions,
			args: ({ model }) => (model.draft === null ? undefined : {}),
		},
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ model: { draft } }) =>
				draft === null || draft.loader === 'vanilla' ? undefined : { loader: draft.loader },
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ model: { draft } }) =>
				draft === null || draft.loader === 'vanilla' || draft.gameVersion === ''
					? undefined
					: { loader: draft.loader, gameVersion: draft.gameVersion },
		},
	},
})
	.make({
		init: () => ({ draft: null, pending: null, asking: null }),
		// The form stays while it saves, and closes once what is installed changed.
		subscriptions: ({ props: { installed } }) => [
			Subscription.make(
				'installed',
				`${installed.loader} ${installed.gameVersion} ${installed.loaderVersion}`,
				() => Stream.make(Message.Edited({ draft: null })),
			),
		],
		update: ($, message) => {
			const act = (action: InstallationAction) =>
				$.evolve({ asking: null, draft: null }).emit(
					action === 'repair'
						? InstallationSettingsEvents.Repaired()
						: action === 'unlink'
							? InstallationSettingsEvents.Unlinked()
							: InstallationSettingsEvents.Reinstalled(),
				)
			return Message.match(message, {
				Edited: ({ draft }) => $.evolve({ draft }),
				ClickedSave: ({ installation }) => {
					const { installed, of } = $.props
					// Only a Core turns content off for good reason: an instance's content is its user's to sort.
					const variant =
						of._tag === 'Instance' || installed.loader === null
							? null
							: installation.loader !== installed.loader
								? 'loader-change'
								: installed.loader !== 'vanilla' &&
									  installation.gameVersion !== installed.gameVersion
									? 'game-version-change'
									: null
					return variant === null
						? $.emit(InstallationSettingsEvents.Saved({ installation, content: 'keep' }))
						: $.evolve({ pending: { installation, variant } })
				},
				PickedContentChange: ({ change }) =>
					$.model.pending === null
						? $.model
						: $.evolve({ pending: null }).emit(
								InstallationSettingsEvents.Saved({
									installation: $.model.pending.installation,
									content: change,
								}),
							),
				ClickedReset: () =>
					$.evolve({ pending: null, draft: null }).emit(InstallationSettingsEvents.Reset()),
				CancelledContentChange: () => $.evolve({ pending: null }),
				Asked: ({ action, shift }) =>
					(shift && action !== 'repair') ||
					($.props.skipWarnings === true && action !== 'reinstall')
						? act(action)
						: $.evolve({ asking: action }),
				Confirmed: ({ action }) => act(action),
				CancelledAction: () => $.evolve({ asking: null }),
				ClickedChangeVersion: () => $.emit(InstallationSettingsEvents.ChangeVersion()),
			})
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { of, installed, pack, managed, busyMessage, running } = h.props
			const isServer = of._tag === 'Server'
			const busy = h.props.busy || running !== null
			const why = busyMessage ?? undefined
			const explained = <R>(key: string, trigger: View.Content<Message, R>) =>
				HoverTip(h, { key, text: why, labelled: false, trigger })
			// A Core installs a Modrinth modpack from a file only, so it has no version to change to.
			const reinstallable =
				pack !== null && (pack.kind === 'file' || (pack.kind === 'modrinth' && !isServer))
			const heading = (text: string) =>
				h.h2.class('m-0 text-lg font-semibold text-contrast').children(text)
			const section = <R = never>(...children: ReadonlyArray<View.Content<Message, R> | false>) =>
				h.section.class('flex flex-col gap-2.5').children(...children)
			const versionLabel = (loader: ModLoader) =>
				t(messages.loaderVersion, { loader: formatLoaderLabel(loader) })

			const info = () => {
				const { loader, gameVersion, loaderVersion } = installed
				const rows: ReadonlyArray<readonly [string, string | null]> = [
					[t(commonMessages.platformLabel), loader === null ? null : formatLoaderLabel(loader)],
					[t(commonMessages.gameVersionLabel), gameVersion],
					...(loader !== null && loader !== 'vanilla' && loaderVersion !== null
						? [[versionLabel(loader), loaderVersion] as const]
						: []),
				]
				return h.div
					.class('card-surface flex flex-col gap-2.5 rounded-xl border-surface-5 p-4 shadow-none')
					.children(
						rows.map(([label, value]) =>
							h.div
								.key(label)
								.class('flex items-center justify-between')
								.children(
									h.span.class('text-primary').children(label),
									h.span.class('font-semibold text-contrast').children(value),
								),
						),
					)
			}

			const repair = () =>
				section(
					heading(t(isServer ? messages.repairServer : messages.repairInstance)),
					h.div.children(
						explained(
							'repair',
							Button(h, { disabled: busy })
								.on('click', Message.Asked({ action: 'repair', shift: false }))
								.children(
									HammerIcon(h).class('size-5').attr('aria-hidden', 'true'),
									t(
										running === 'repair'
											? commonMessages.repairingButton
											: commonMessages.repairButton,
									),
								),
						),
					),
					h.span
						.class('text-primary')
						.children(
							t(
								!isServer
									? messages.repairInstanceDescription
									: pack !== null && pack.kind !== 'instance'
										? messages.repairServerPackDescription
										: messages.repairServerDescription,
							),
						),
				)

			const packCard = (pack: InstalledPack, title: string) => {
				const { owner, versionNumber, filename } = pack
				const link = pack.link ?? undefined
				const bottomVersion = filename === null ? versionNumber : null
				return section(
					heading(
						pack.kind === 'instance'
							? t(messages.linked, { projectType: t(messages.instance) })
							: t(commonMessages.installedModpackTitle),
					),
					h.div
						.class(
							'card-surface flex items-center gap-2.5 rounded-xl border-surface-5 p-3 shadow-none',
						)
						.children(
							AutoLink(h, { to: link })
								.class('shrink-0')
								.children(
									Avatar(h, {
										key: 'icon',
										props: {
											src: pack.iconUrl,
											alt: title,
											size: '3.5rem',
											noShadow: true,
											raised: true,
										},
									}),
								),
							h.div.class('flex min-w-0 flex-col gap-1').children(
								h.div.class('flex min-w-0 flex-col').children(
									AutoLink(h, { to: link })
										.class(
											'truncate font-semibold text-contrast',
											link !== undefined && 'hover:underline',
										)
										.children(title),
									filename !== null &&
										h.div
											.class('flex min-w-0 items-center gap-1.5 text-sm text-secondary')
											.children(
												h.span.class('truncate').children(filename),
												versionNumber !== null && [
													BulletDivider(h).class('!mx-0 shrink-0'),
													h.span.class('shrink-0 whitespace-nowrap').children(versionNumber),
												],
											),
								),
								(owner !== null || bottomVersion !== null) &&
									h.div.class('flex items-center gap-2 text-sm text-secondary').children(
										owner !== null &&
											AutoLink(h, {
												to:
													owner.type === 'user'
														? AppRoute.User.href({ params: { user: owner.name } })
														: `https://modrinth.com/organization/${owner.id}`,
											})
												.class('flex items-center gap-1.5 hover:underline')
												.children(
													Avatar(h, {
														key: 'owner',
														props: {
															src: owner.iconUrl,
															alt: owner.name,
															size: '1.25rem',
															circle: owner.type === 'user',
															noShadow: true,
														},
													}),
													h.span.class('font-medium').children(owner.name),
												),
										owner !== null && bottomVersion !== null && '·',
										bottomVersion !== null && h.span.class('font-medium').children(bottomVersion),
									),
							),
						),
					...(reinstallable
						? [
								h.div
									.class('flex flex-wrap gap-2')
									.children(
										explained(
											'change-version',
											Button(h, { disabled: busy })
												.on('click', Message.ClickedChangeVersion())
												.children(
													ArrowLeftRightIcon(h).class('size-5').attr('aria-hidden', 'true'),
													t(commonMessages.changeVersionButton),
												),
										),
									),
								managed &&
									Admonition(h, {
										type: 'warning',
										header: t(messages.managedHeader),
										body: t(messages.managedBody),
									}).class('shadow-none'),
							]
						: []),
				)
			}

			const unlink = (pack: InstalledPack) =>
				section(
					heading(
						pack.kind === 'instance'
							? t(messages.unlinkInstanceTitle)
							: t(messages.linked, {
									projectType: t(
										pack.kind === 'project' ? messages.serverProject : messages.modpack,
									),
								}),
					),
					h.div.children(
						explained(
							'unlink',
							Button(h, { type: 'colored', color: 'orange', disabled: busy })
								.on('click', ({ shift }) => Message.Asked({ action: 'unlink', shift }))
								.children(
									UnlinkIcon(h).class('size-5').attr('aria-hidden', 'true'),
									t(
										pack.kind === 'instance'
											? messages.unlinkInstanceButton
											: pack.kind === 'project'
												? messages.unlink
												: commonMessages.unlinkModpackButton,
									),
								),
						),
					),
					h.span.class('text-primary').children(
						pack.kind === 'instance'
							? t(messages.unlinkInstanceDescription)
							: t(messages.unlinkDescription, {
									type: t(isServer ? messages.server : messages.instance),
									projectType: t(pack.kind === 'project' ? messages.server : messages.modpack),
								}),
					),
				)

			const reinstall = () =>
				section(
					heading(t(messages.reinstallTitle)),
					h.div.children(
						explained(
							'reinstall',
							Button(h, { type: 'colored', color: 'red', disabled: busy })
								.on('click', ({ shift }) => Message.Asked({ action: 'reinstall', shift }))
								.children(
									DownloadIcon(h).class('size-5').attr('aria-hidden', 'true'),
									t(
										running === 'reinstall'
											? messages.reinstalling
											: commonMessages.reinstallModpackButton,
									),
								),
						),
					),
					h.span
						.class('text-primary')
						.children(
							isServer
								? t(messages.reinstallServerDescription)
								: t(messages.reinstallDescription, { type: t(messages.instances) }),
						),
				)

			const shown = () =>
				section(
					heading(t(commonMessages.installationInfoTitle)),
					info(),
					...(pack === null
						? [
								h.div.class('flex flex-wrap gap-2').children(
									explained(
										'edit',
										Button(h, { type: 'colored', color: 'orange', disabled: busy })
											.on(
												'click',
												Message.Edited({
													draft: {
														loader: installed.loader ?? 'vanilla',
														gameVersion: installed.gameVersion ?? '',
														loaderVersion: installed.loaderVersion,
														snapshots: false,
													},
												}),
											)
											.children(
												PencilIcon(h).class('size-5').attr('aria-hidden', 'true'),
												t(commonMessages.editButton),
											),
									),
								),
								h.div
									.class('flex items-start gap-2')
									.children(
										CircleAlertIcon(h)
											.class('mt-0.5 size-5 shrink-0 text-orange')
											.attr('aria-hidden', 'true'),
										h.span
											.class('text-primary')
											.children(
												t(isServer ? messages.editWarningServer : messages.editWarningInstance),
											),
									),
							]
						: []),
				)

			const form = (draft: typeof Draft.Type) => {
				const edit = (change: Partial<typeof Draft.Type>) =>
					Message.Edited({ draft: { ...draft, ...change } })
				const supported =
					draft.loader === 'vanilla'
						? 'any'
						: AsyncResult.getOrElse(
								AsyncResult.map(h.queries.loaderGameVersions, (versions) => new Set(versions)),
								() => undefined,
							)
				const all = AsyncResult.getOrElse(h.queries.gameVersions, () => [])
				const offered =
					offeredGameVersions(
						isServer ? serverGameVersions(all) : all,
						supported,
						draft.snapshots,
					) ?? []
				const gameVersions =
					draft.gameVersion === '' || offered.includes(draft.gameVersion)
						? offered
						: [draft.gameVersion, ...offered]
				const loaderVersions = AsyncResult.getOrElse(h.queries.loaderVersions, () => [])
				const loaderVersion =
					draft.loader === 'vanilla'
						? null
						: ((loaderVersions.find((each) => each.id === draft.loaderVersion) ?? loaderVersions[0])
								?.id ?? null)
				const hasSnapshots = all.some(
					({ version, versionType }) =>
						versionType !== 'release' && (supported === 'any' || supported?.has(version) === true),
				)
				const changed =
					draft.loader !== installed.loader ||
					draft.gameVersion !== installed.gameVersion ||
					(draft.loader !== 'vanilla' && loaderVersion !== installed.loaderVersion)
				const valid =
					draft.gameVersion !== '' && (draft.loader === 'vanilla' || loaderVersion !== null)
				const field = <R = never>(
					label: string,
					control: View.Content<Message, R>,
					unread: View.Content<Message> | false = false,
				) =>
					h.div
						.class('flex flex-col gap-2.5')
						.children(h.span.class('font-semibold text-contrast').children(label), control, unread)
				const unreadGameVersions = unreadVersions(
					h,
					h.queries.gameVersions,
					...(draft.loader === 'vanilla' ? [] : [h.queries.loaderGameVersions]),
				)
				return section(
					heading(t(messages.edit)),
					h.div
						.class(
							'card-surface flex flex-col gap-3 rounded-xl border-surface-5 bg-transparent p-4 shadow-none',
						)
						.children(
							field(
								t(commonMessages.platformLabel),
								SegmentedControl(h, {
									label: t(messages.selectPlatform),
									items: (isServer ? serverLoaders : newInstanceLoaders).map((value) => ({
										value,
										label: formatLoaderLabel(value),
										disabled: busy,
										tooltip: busy ? why : undefined,
									})),
									value: draft.loader,
									onSelect: (loader) => edit({ loader, loaderVersion: null }),
								}),
							),
							field(
								t(commonMessages.gameVersionLabel),
								SearchableCombobox(h, {
									key: 'game-version',
									props: {
										options: gameVersions.map((id) => ({ value: id, label: id })),
										value: draft.gameVersion === '' ? null : draft.gameVersion,
										placeholder: t(commonMessages.selectVersionPlaceholder),
										emptyLabel: t(
											AsyncResult.isInitial(h.queries.gameVersions) ||
												(supported === undefined && unreadGameVersions === false)
												? commonMessages.loadingLabel
												: commonMessages.noResultsFoundLabel,
										),
										disabled: busy,
										...(hasSnapshots
											? {
													footer: {
														label: t(
															draft.snapshots
																? commonMessages.hideSnapshotsButton
																: commonMessages.showAllVersionsButton,
														),
														on: draft.snapshots,
													},
												}
											: {}),
									},
									onEmit: {
										Selected: ({ value }) => edit({ gameVersion: value, loaderVersion: null }),
										FooterClicked: () => edit({ snapshots: !draft.snapshots }),
									},
								}),
								unreadGameVersions,
							),
							draft.loader !== 'vanilla' &&
								field(
									versionLabel(draft.loader),
									SearchableCombobox(h, {
										key: 'loader-version',
										props: {
											options: loaderVersions.map(({ id, channel }) => ({
												value: id,
												label: loaderVersionLabel(draft.loader, id),
												...(channel === undefined ? {} : { channel }),
											})),
											value: loaderVersion,
											placeholder: t(commonMessages.selectVersionPlaceholder),
											emptyLabel: t(
												AsyncResult.isInitial(h.queries.loaderVersions)
													? commonMessages.loadingLabel
													: commonMessages.noResultsFoundLabel,
											),
											disabled: busy,
										},
										onEmit: {
											Selected: ({ value }) => edit({ loaderVersion: value }),
											FooterClicked: () => undefined,
										},
									}),
									unreadVersions(h, h.queries.loaderVersions),
								),
							h.div.class('flex flex-wrap gap-2').children(
								explained(
									'save',
									Button(h, {
										type: 'colored',
										color: 'brand',
										disabled: !valid || !changed || busy,
									})
										.on(
											'click',
											Message.ClickedSave({
												installation: {
													loader: draft.loader,
													gameVersion: draft.gameVersion,
													loaderVersion,
												},
											}),
										)
										.children(
											SaveIcon(h).attr('aria-hidden', 'true'),
											t(running === 'save' ? messages.saving : commonMessages.saveButton),
										),
								),
								Button(h)
									.on('click', Message.Edited({ draft: null }))
									.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							),
						),
				)
			}

			if (h.props.loading)
				return h.div.class('flex items-center justify-center py-12').children(LoadingIndicator(h))
			return h.div.class('flex flex-col gap-6').children(
				pack === null && model.draft !== null ? form(model.draft) : shown(),
				pack !== null && [
					pack.title !== null && packCard(pack, pack.title),
					!managed && unlink(pack),
					reinstallable && reinstall(),
				],
				(pack === null
					? installed.loader !== 'vanilla' && installed.loader !== null
					: isServer || pack.kind !== 'file') && repair(),
				h.slots.extra,
				ConfirmInstallation(h, {
					key: 'confirm',
					props: {
						action: model.asking,
						of,
						packTitle: pack?.title ?? null,
						followsInstance: pack?.kind === 'instance',
						shiftSkips: true,
					},
					onEmit: {
						Confirmed: ({ action }) => Message.Confirmed({ action }),
						Cancelled: () => Message.CancelledAction(),
					},
				}),
				isServer &&
					IncompatibleContentModal(h, {
						key: 'incompatible',
						props: { variant: model.pending?.variant ?? null, of },
						onEmit: {
							Picked: ({ change }) => Message.PickedContentChange({ change }),
							Reset: () => Message.ClickedReset(),
							Cancelled: () => Message.CancelledContentChange(),
						},
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(GameVersions.layer, LoaderGameVersions.layer, LoaderVersions.layer),
		),
	)
