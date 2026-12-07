import { localAccounts } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'

/** Fails when the Minecraft authentication servers can't be reached. */
export const check_reachable = Local.use((local) =>
	local.call(localAccounts.checkMinecraftReachable),
)

/**
 * Signs in to a Minecraft account through Microsoft's device flow, in the App. Succeeds with
 * `null` when the user cancels it.
 */
export const login = Local.use((local) => local.call(localAccounts.signInToMinecraft)).pipe(
	Effect.catchIf(
		(error) => error.code === 'login_canceled',
		() => Effect.succeed(null),
	),
)

export const get_default_user = Local.use((local) =>
	local.call(localAccounts.getDefaultMinecraftAccount),
)

export const set_default_user = (user: string) =>
	Local.use((local) => local.call(localAccounts.setDefaultMinecraftAccount, { body: user }))

export const remove_user = (user: string) =>
	Local.use((local) => local.call(localAccounts.removeMinecraftAccount, { params: { id: user } }))

export const users = Local.use((local) => local.call(localAccounts.listMinecraftAccounts))
