import { Desktop } from '@amberite/client-runtime/desktop'
import {
	MinecraftAccountTaken,
	MinecraftSignInFailed,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

const unknownFailure = (detail: string) => new SignInFailed({ reason: 'unknown', detail })

/**
 * Signs in to Amberite with a Minecraft account of the launcher, or, for null, with one Microsoft's
 * window signs in to. Succeeds with false when that window was closed.
 */
export class SignIn extends Command.Service<SignIn>()('account/SignIn', {
	args: { minecraftId: Schema.NullOr(Schema.String) },
	success: Schema.Boolean,
	error: Schema.Union([SignInFailed, MinecraftSignInFailed]),
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ minecraftId }) =>
					desktop.SignIn({ minecraftId }).pipe(
						Effect.as(true),
						Effect.catchTags({
							SignInCanceled: () => Effect.succeed(false),
							AccountNotFound: (error) => Effect.fail(unknownFailure(error.message)),
							RpcClientError: (error) => Effect.fail(unknownFailure(error.message)),
						}),
						// A window waits on this, so even a bug must end it.
						Effect.catchDefect((defect) => Effect.fail(unknownFailure(String(defect)))),
					),
		),
	)
}

/**
 * Links the Minecraft account Microsoft's window signs in to, which always asks them to sign in. Closing
 * the window is no failure.
 */
export class LinkMinecraftAccount extends Command.Service<LinkMinecraftAccount>()(
	'account/LinkMinecraftAccount',
	{
		error: Schema.Union([
			SignInFailed,
			MinecraftSignInFailed,
			MinecraftAccountTaken,
			TooManyMinecraftAccounts,
		]),
		mode: 'switch',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.LinkMinecraftAccount().pipe(
					Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
					Effect.catchTags({
						SignInCanceled: () => Effect.void,
						RpcClientError: (error) => Effect.fail(unknownFailure(error.message)),
					}),
					Effect.catchDefect((defect) => Effect.fail(unknownFailure(String(defect)))),
				),
		),
	)
}
