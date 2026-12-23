import { Desktop } from '@amberite/client-runtime/desktop'
import { LinkedAccountsTag, UsersTag } from '@amberite/client-runtime/queries/desktop'
import {
	MinecraftSignInFailed,
	NotLinked,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

const unknownFailure = (detail: string) => new SignInFailed({ reason: 'unknown', detail })

/**
 * Signs in to Amberite with a Minecraft account of the launcher, or, for null, with one Microsoft's
 * window signs in to. Succeeds with null when that window was closed.
 */
export class SignIn extends Command.Service<SignIn>()('account/SignIn', {
	args: { minecraftId: Schema.NullOr(Schema.String) },
	success: Schema.NullOr(Schema.Struct({ minecraftId: Schema.String, created: Schema.Boolean })),
	error: Schema.Union([SignInFailed, MinecraftSignInFailed]),
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ minecraftId }) =>
					desktop.SignIn({ minecraftId }).pipe(
						Effect.catchTags({
							SignInCanceled: () => Effect.succeed(null),
							AccountNotFound: (error) => Effect.fail(unknownFailure(error.message)),
							RpcClientError: (error) => Effect.fail(unknownFailure(error.message)),
						}),
						// A window waits on this, so even a bug must end it.
						Effect.catchDefect((defect) => Effect.fail(unknownFailure(String(defect)))),
					),
		),
	)
}

/** Links Minecraft accounts of the launcher to the signed-in account, answering those it could not. */
export class LinkMinecraftAccounts extends Command.Service<LinkMinecraftAccounts>()(
	'account/LinkMinecraftAccounts',
	{
		args: { ids: Schema.Array(Schema.String) },
		success: Schema.Array(NotLinked),
		error: Schema.Union([SignInFailed, TooManyMinecraftAccounts]),
		invalidates: () => [LinkedAccountsTag, UsersTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ ids }) =>
					desktop.LinkMinecraftAccounts({ ids }).pipe(
						Effect.catchTags({
							RpcClientError: (error) => Effect.fail(unknownFailure(error.message)),
						}),
						Effect.catchDefect((defect) => Effect.fail(unknownFailure(String(defect)))),
					),
		),
	)
}
