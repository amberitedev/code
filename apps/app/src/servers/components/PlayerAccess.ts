import { Cores } from '@amberite/client-runtime/core'
import { ServerActivity, ServerPlayerLists } from '@amberite/client-runtime/servers'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftHead } from '../../account/components/MinecraftHead.ts'
import { answer } from '../servers.ts'

const messages = defineMessages({
	unreachable: {
		id: 'servers.player-access.unreachable',
		defaultMessage: "Can't reach this server's players",
	},
	unreachableDescription: {
		id: 'servers.player-access.unreachable-description',
		defaultMessage: 'Check that your Core is running, then try again.',
	},
	title: { id: 'servers.player-access.title', defaultMessage: 'Who can join' },
	whitelist: { id: 'servers.player-access.whitelist', defaultMessage: 'Whitelist' },
	whitelistOn: {
		id: 'servers.player-access.whitelist-on',
		defaultMessage:
			"Only these players and the server's operators can join. Everyone you share the server with is added for you.",
	},
	whitelistOff: {
		id: 'servers.player-access.whitelist-off',
		defaultMessage: 'Off. Anyone who finds this server can join, unless they are banned.',
	},
	shared: { id: 'servers.player-access.shared', defaultMessage: 'Shared' },
	remove: {
		id: 'servers.player-access.remove',
		defaultMessage: 'Remove {name} from the whitelist',
	},
	allow: { id: 'servers.player-access.allow-name', defaultMessage: 'Minecraft name to add' },
	add: { id: 'servers.player-access.add', defaultMessage: 'Add player' },
	banned: { id: 'servers.player-access.banned', defaultMessage: 'Banned players' },
	bannedDescription: {
		id: 'servers.player-access.banned-description',
		defaultMessage: 'They cannot join, even when they are on the whitelist.',
	},
	unban: { id: 'servers.player-access.unban', defaultMessage: 'Unban {name}' },
	ban: { id: 'servers.player-access.ban-name', defaultMessage: 'Minecraft name to ban' },
	reason: { id: 'servers.player-access.ban-reason', defaultMessage: 'Reason (optional)' },
	banPlayer: { id: 'servers.player-access.ban', defaultMessage: 'Ban player' },
})

const Change = Schema.TaggedUnion({
	SetWhitelist: { on: Schema.Boolean },
	Allow: { name: Schema.String },
	Disallow: { id: Schema.String },
	Ban: { name: Schema.String, reason: Schema.NullOr(Schema.String) },
	Unban: { id: Schema.String },
})
type Change = typeof Change.Type

const Field = Schema.Literals(['allow', 'ban', 'reason'])

const Message = UiSchema.TaggedEnum({
	Typed: { field: Field, text: Schema.String },
	Toggled: { on: Schema.Boolean },
	SubmittedAllow: {},
	SubmittedBan: {},
	ClickedRemove: { id: Schema.String },
	ClickedUnban: { id: Schema.String },
	Changed: { change: Change },
	Failed: { change: Change, message: Schema.String },
})

export class ChangePlayerAccess extends Command.Service<ChangePlayerAccess>()(
	'servers/ChangePlayerAccess',
	{
		args: { coreId: Schema.String, serverId: Schema.String, change: Change },
		success: Message,
		invalidates: () => [ServerActivity],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, change }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							Change.match(change, {
								SetWhitelist: ({ on }) => core.SetWhitelist({ serverId, on }),
								Allow: ({ name }) => core.AllowPlayer({ serverId, name }),
								Disallow: ({ id }) => core.DisallowPlayer({ serverId, id }),
								Ban: ({ name, reason }) => core.BanPlayer({ serverId, name, reason }),
								Unban: ({ id }) => core.UnbanPlayer({ serverId, id }),
							}),
						),
					).pipe(
						answer(
							() => Message.Changed({ change }),
							(message) => Message.Failed({ change, message }),
						),
					),
		),
	)
}

const isBan = ({ _tag }: Change) => _tag === 'Ban' || _tag === 'Unban'

const CARD =
	'flex flex-col gap-4 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 card-shadow [--color-input-bg:var(--surface-4)]'
const LIST = 'm-0 flex list-none flex-col gap-1.5 p-0'

/** Who may join a server: its whitelist, which sharing the server fills in, and its bans. */
export const PlayerAccess = Html.component({
	name: 'PlayerAccess',
	props: Schema.Struct({ coreId: Schema.String, serverId: Schema.String }),
	model: Schema.Struct({
		allow: Schema.String,
		ban: Schema.String,
		reason: Schema.String,
		failed: Schema.NullOr(Schema.Struct({ change: Change, message: Schema.String })),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		lists: {
			query: ServerPlayerLists,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
	},
})
	.make({
		init: () => ({ allow: '', ban: '', reason: '', failed: null }),
		update: {
			Typed: ($, { field, text }) => $.set({ ...$.model, [field]: text, failed: null }),
			Toggled: ($, { on }) =>
				$.run(ChangePlayerAccess.make({ ...$.props, change: { _tag: 'SetWhitelist', on } })),
			SubmittedAllow: ($) => {
				const name = $.model.allow.trim()
				return name === ''
					? $.model
					: $.run(ChangePlayerAccess.make({ ...$.props, change: { _tag: 'Allow', name } }))
			},
			SubmittedBan: ($) => {
				const name = $.model.ban.trim()
				const reason = $.model.reason.trim() || null
				return name === ''
					? $.model
					: $.run(ChangePlayerAccess.make({ ...$.props, change: { _tag: 'Ban', name, reason } }))
			},
			ClickedRemove: ($, { id }) =>
				$.run(ChangePlayerAccess.make({ ...$.props, change: { _tag: 'Disallow', id } })),
			ClickedUnban: ($, { id }) =>
				$.run(ChangePlayerAccess.make({ ...$.props, change: { _tag: 'Unban', id } })),
			Changed: ($, { change }) =>
				$.set({
					...$.model,
					// What was typed since it was sent stays.
					...(change._tag === 'Allow' && $.model.allow.trim() === change.name && { allow: '' }),
					...(change._tag === 'Ban' &&
						$.model.ban.trim() === change.name && {
							ban: '',
							...(($.model.reason.trim() || null) === change.reason && { reason: '' }),
						}),
					failed: null,
				}),
			Failed: ($, { change, message }) => $.set({ ...$.model, failed: { change, message } }),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			if (AsyncResult.isFailure(h.queries.lists))
				return EmptyState(h, {
					type: 'no-connection',
					heading: t(messages.unreachable),
					description: t(messages.unreachableDescription),
				})
			if (!AsyncResult.isSuccess(h.queries.lists)) return h.div
			const { whitelistOn, allowed, banned } = h.queries.lists.value
			const busy = h.isRunning(ChangePlayerAccess)

			const failure = (ban: boolean) =>
				model.failed !== null &&
				isBan(model.failed.change) === ban &&
				h.p
					.key('failure')
					.attr('role', 'alert')
					.class('m-0 text-red')
					.children(model.failed.message)

			const field = (name: typeof Field.Type) => {
				const label = t(messages[name])
				return Input(h, {
					key: name,
					value: model[name],
					placeholder: label,
					autocomplete: 'off',
					spellcheck: false,
					inputAttrs: { 'aria-label': label },
					wrapperClass: name === 'reason' ? 'min-w-40 flex-2' : 'min-w-40 flex-1',
					onInput: (value) => Message.Typed({ field: name, text: String(value ?? '') }),
				})
			}

			/** One player of `list`, which someone can be on both of. */
			const row = (
				list: 'allowed' | 'banned',
				{ id, name }: { readonly id: string; readonly name: string },
				note: View.Content<typeof Message.Type> | false,
				takeOff: { readonly label: string; readonly message: typeof Message.Type },
			) =>
				h.li
					.key(id)
					.class('flex min-h-12 items-center gap-3 rounded-xl bg-surface-2 px-3 py-2')
					.children(
						Avatar(h, {
							key: `${list}-head-${id}`,
							props: { src: minecraftHead(id), size: '32px' },
						}),
						h.span.class('min-w-0 flex-1 truncate font-semibold text-contrast').children(name),
						note,
						Tooltip(h, {
							key: `${list}-take-off-${id}`,
							text: takeOff.label,
							trigger: IconButton(h, { label: takeOff.label, size: 'sm', disabled: busy })
								.on('click', takeOff.message)
								.children(XIcon(h)),
						}),
					)

			return h.div.class('flex flex-col gap-4').children(
				h.h2.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.title)),
				h.section
					.key('whitelist')
					.attr('aria-label', t(messages.whitelist))
					.class(CARD)
					.children(
						h.div.class('flex items-center justify-between gap-4').children(
							h.div
								.class('flex flex-col gap-1')
								.children(
									h.span.class('font-semibold text-contrast').children(t(messages.whitelist)),
									h.span
										.class('text-sm text-secondary')
										.children(whitelistOn ? t(messages.whitelistOn) : t(messages.whitelistOff)),
								),
							Toggle(h, {
								label: t(messages.whitelist),
								value: whitelistOn,
								disabled: busy,
								onInput: (on) => Message.Toggled({ on }),
							}),
						),
						allowed.length > 0 &&
							h.ul
								.key('list')
								.class(LIST)
								.children(
									allowed.map((player) =>
										row(
											'allowed',
											player,
											player.shared &&
												h.span
													.class('rounded-full bg-button-bg px-2.5 py-1 text-sm font-semibold')
													.children(t(messages.shared)),
											{
												label: t(messages.remove, { name: player.name }),
												message: Message.ClickedRemove({ id: player.id }),
											},
										),
									),
								),
						h.form
							.key('form')
							.class('flex flex-wrap items-center gap-2')
							.on('submit', Message.SubmittedAllow(), { preventDefault: true })
							.children(
								field('allow'),
								Button(h, {
									nativeType: 'submit',
									disabled: busy || model.allow.trim() === '',
								}).children(PlusIcon(h), t(messages.add)),
							),
						failure(false),
					),
				h.section
					.key('bans')
					.attr('aria-label', t(messages.banned))
					.class(CARD)
					.children(
						h.div
							.class('flex flex-col gap-1')
							.children(
								h.span.class('font-semibold text-contrast').children(t(messages.banned)),
								h.span.class('text-sm text-secondary').children(t(messages.bannedDescription)),
							),
						banned.length > 0 &&
							h.ul
								.key('list')
								.class(LIST)
								.children(
									banned.map((player) =>
										row(
											'banned',
											player,
											player.reason !== null &&
												h.span
													.class('min-w-0 truncate text-sm text-secondary')
													.children(player.reason),
											{
												label: t(messages.unban, { name: player.name }),
												message: Message.ClickedUnban({ id: player.id }),
											},
										),
									),
								),
						h.form
							.key('form')
							.class('flex flex-wrap items-center gap-2')
							.on('submit', Message.SubmittedBan(), { preventDefault: true })
							.children(
								field('ban'),
								field('reason'),
								Button(h, {
									nativeType: 'submit',
									color: 'red',
									disabled: busy || model.ban.trim() === '',
								}).children(t(messages.banPlayer)),
							),
						failure(true),
					),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerPlayerLists.layer, ChangePlayerAccess.layer)))
