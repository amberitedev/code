import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchAccount } from '@amberite/client-runtime/queries/desktop'
import { DisplayName } from '@amberite/contracts/backend'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Textarea } from '@amberite/ui/components/base/inputs/Textarea'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as ByteSize from 'effect/ByteSize'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { RetryAccount } from './AccountTab.ts'

const messages = defineMessages({
	description: {
		id: 'settings.profile.amberite-description',
		defaultMessage: 'Everyone on Amberite can see your profile.',
	},
	profilePicture: {
		id: 'settings.profile.profile-picture.title',
		defaultMessage: 'Profile picture',
	},
	displayName: { id: 'settings.profile.display-name.title', defaultMessage: 'Display name' },
	displayNameDescription: {
		id: 'settings.profile.display-name.description',
		defaultMessage:
			'The name friends see first. Leave it empty to go by your Minecraft name, {username}.',
	},
	bioTitle: { id: 'settings.profile.bio.title', defaultMessage: 'Bio' },
	bioDescription: {
		id: 'settings.profile.bio.description',
		defaultMessage: 'A short description to tell everyone a little bit about you.',
	},
	saveError: { id: 'settings.profile.save-error', defaultMessage: 'Failed to update profile' },
	loadError: {
		id: 'settings.profile.load-error',
		defaultMessage: 'Your profile could not be loaded.',
	},
	imageTooLarge: {
		id: 'settings.profile.image-too-large',
		defaultMessage: 'A profile picture can be at most 512 KiB.',
	},
})

const isDisplayName = Schema.is(DisplayName)
const BIO_MAX_LENGTH = 160
// The backend refuses a bigger picture.
const AVATAR_MAX = ByteSize.kibibytes(512)

const Message = UiSchema.TaggedEnum({
	TypedDisplayName: { value: Schema.String },
	TypedBio: { value: Schema.String },
	PickedAvatar: { file: Schema.instanceOf(File) },
	RejectedAvatar: {},
	ClickedRemoveAvatar: {},
	ClickedRetry: {},
	Saved: { displayName: Schema.NullOr(Schema.String), bio: Schema.NullOr(Schema.String) },
	SavedAvatar: {},
	Failed: { detail: Schema.String },
})

/** Empty goes back to the username. */
const canSave = (typed: string) => typed.trim() === '' || isDisplayName(typed.trim())

const failed = (error: { readonly message: string }) => Message.Failed({ detail: error.message })

/**
 * Saves the typed display name and bio once typing rests: a new keystroke replaces a save that has
 * not started. `null` leaves a field as it is, and an empty display name goes back to the username.
 */
export class SaveProfile extends Command.Service<SaveProfile>()('settings/SaveProfile', {
	args: {
		userId: Schema.String,
		displayName: Schema.NullOr(Schema.String),
		bio: Schema.NullOr(Schema.String),
	},
	success: Message,
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ userId, displayName, bio }) =>
					Effect.sleep('500 millis').pipe(
						Effect.andThen(
							backend.EditUser({
								id: userId,
								...(displayName === null ? {} : { displayName: displayName.trim() || null }),
								...(bio === null ? {} : { bio }),
							}),
						),
						Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
						Effect.as(Message.Saved({ displayName, bio })),
						Effect.catch((error) => Effect.succeed(failed(error))),
					),
		),
	)
}

class ChangeAvatar extends Command.Service<ChangeAvatar>()('settings/ChangeAvatar', {
	args: { userId: Schema.String, file: Schema.instanceOf(File) },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ userId, file }) =>
					Effect.promise(() => file.arrayBuffer()).pipe(
						Effect.flatMap((buffer) =>
							backend.ChangeAvatar({
								id: userId,
								ext: file.type.split('/').at(-1) ?? 'png',
								image: new Uint8Array(buffer),
							}),
						),
						Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
						Effect.as(Message.SavedAvatar()),
						Effect.catch((error) => Effect.succeed(failed(error))),
					),
		),
	)
}

class RemoveAvatar extends Command.Service<RemoveAvatar>()('settings/RemoveAvatar', {
	args: { userId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ userId }) =>
					backend.RemoveAvatar({ id: userId }).pipe(
						Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
						Effect.as(Message.SavedAvatar()),
						Effect.catch((error) => Effect.succeed(failed(error))),
					),
		),
	)
}

/**
 * The signed-in account's public profile: its picture, display name and bio. Typing saves once it
 * rests; a draft shows until the saved profile catches up.
 */
export const ProfileTabNoDeps = Html.component({
	name: 'ProfileTab',
	props: Schema.Struct({ userId: Schema.String }),
	model: Schema.Struct({
		displayName: Schema.NullOr(Schema.String),
		bio: Schema.NullOr(Schema.String),
		avatarSaving: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
	},
}).make({
	init: () => ({ displayName: null, bio: null, avatarSaving: false }),
	update: {
		TypedDisplayName: ($, { value }) => {
			const next = $.evolve({ displayName: value })
			return canSave(value)
				? next.run(
						SaveProfile.make({ userId: $.props.userId, displayName: value, bio: $.model.bio }),
					)
				: next
		},
		TypedBio: ($, { value }) => {
			const next = $.evolve({ bio: value })
			const displayName =
				$.model.displayName !== null && canSave($.model.displayName) ? $.model.displayName : null
			return value.length <= BIO_MAX_LENGTH
				? next.run(SaveProfile.make({ userId: $.props.userId, displayName, bio: value }))
				: next
		},
		// A field typed again since this save keeps its draft.
		Saved: ($, { displayName, bio }) =>
			$.evolve({
				displayName: $.model.displayName === displayName ? null : $.model.displayName,
				bio: $.model.bio === bio ? null : $.model.bio,
			}),
		PickedAvatar: ($, { file }) =>
			$.evolve({ avatarSaving: true }).run(ChangeAvatar.make({ userId: $.props.userId, file })),
		RejectedAvatar: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.saveError),
						text: $.reads.intl.formatMessage(messages.imageTooLarge),
						type: 'error',
					},
				}),
			),
		ClickedRemoveAvatar: ($) =>
			$.evolve({ avatarSaving: true }).run(RemoveAvatar.make({ userId: $.props.userId })),
		ClickedRetry: ($) => $.run(RetryAccount.make().pipe(Command.asNoop)),
		SavedAvatar: ($) => $.evolve({ avatarSaving: false }),
		Failed: ($, { detail }) =>
			$.evolve({ displayName: null, bio: null, avatarSaving: false }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.saveError),
						text: detail,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const account = AsyncResult.getOrElse(h.queries.account, () => null)
		const user = account?._tag === 'Known' ? account.user : null
		if (user?.id !== h.props.userId)
			return account?._tag === 'Unreachable'
				? h.div.class('flex flex-col items-center gap-3 text-secondary').children(
						h.span.attr('role', 'alert').children(t(messages.loadError)),
						Button(h, { type: 'outlined', disabled: h.isRunning(RetryAccount) })
							.on('click', Message.ClickedRetry())
							.children(t(commonMessages.retryButton)),
					)
				: h.div
						.class('flex items-center gap-2 text-secondary')
						.children(
							SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
							t(commonMessages.loadingLabel),
						)
		const displayName = model.displayName ?? user.displayName ?? ''
		const bio = model.bio ?? user.bio ?? ''
		// A field's heading is its label.
		const heading = (text: string, field?: string) =>
			h.h2
				.class('m-0 text-lg font-semibold text-contrast')
				.children(field === undefined ? text : h.label.attr('for', field).children(text))
		return h.div.class('flex flex-col gap-4').children(
			h.p.class('m-0 text-secondary').children(t(messages.description)),
			h.hr.class('m-0 h-px w-full border-none bg-divider').attr('aria-hidden', 'true'),
			h.section.class('flex flex-col gap-6').children(
				h.div.class('flex flex-col gap-2.5').children(
					heading(t(messages.profilePicture)),
					h.div.class('flex items-center gap-4').children(
						UserAvatar(h, { key: 'avatar', src: user.avatarUrl, size: '6rem' }),
						h.div.class('flex flex-col gap-2').children(
							FileDrop(h, {
								key: 'avatar-upload',
								props: {
									accept: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
									maxSize: AVATAR_MAX,
									disabled: model.avatarSaving,
								},
								onEmit: {
									Picked: ({ files }) =>
										files[0] === undefined ? undefined : Message.PickedAvatar({ file: files[0] }),
									Rejected: () => Message.RejectedAvatar(),
								},
								view: (drop) =>
									drop
										.trigger(Button(h, { disabled: model.avatarSaving }))
										.children(
											UploadIcon(h).attr('aria-hidden', 'true'),
											` ${t(commonMessages.uploadImageButton)}`,
										),
							}),
							user.avatarUrl !== null &&
								Button(h, { nativeType: 'button', disabled: model.avatarSaving })
									.on('click', Message.ClickedRemoveAvatar())
									.children(
										TrashIcon(h).attr('aria-hidden', 'true'),
										` ${t(commonMessages.removeImageButton)}`,
									),
						),
					),
				),
				h.div.class('flex flex-col gap-2.5').children(
					heading(t(messages.displayName), 'display-name-field'),
					Input(h, {
						key: 'display-name',
						id: 'display-name-field',
						value: displayName,
						placeholder: user.username,
						error: !canSave(displayName),
						onInput: (value) => Message.TypedDisplayName({ value: String(value ?? '') }),
						wrapperClass: 'w-full max-w-md',
					}),
					h.p
						.class('m-0 text-secondary')
						.children(t(messages.displayNameDescription, { username: user.username })),
				),
				h.div.class('flex flex-col gap-2.5').children(
					heading(t(messages.bioTitle), 'bio-field'),
					Textarea(h, {
						id: 'bio-field',
						wrapperClass: 'w-full max-w-xl',
						value: bio,
						error: bio.length > BIO_MAX_LENGTH,
						onInput: (value) => Message.TypedBio({ value }),
					}),
					h.div
						.class(bio.length > BIO_MAX_LENGTH ? 'text-red' : 'text-secondary')
						.children(`${bio.length}/${BIO_MAX_LENGTH}`),
					h.p.class('m-0 text-secondary').children(t(messages.bioDescription)),
				),
			),
		)
	},
})

export const ProfileTab = ProfileTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAccount.layer,
			RetryAccount.layer,
			SaveProfile.layer,
			ChangeAvatar.layer,
			RemoveAvatar.layer,
		),
	),
)
