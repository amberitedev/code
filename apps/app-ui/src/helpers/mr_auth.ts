import {
	localAccounts,
	type ModrinthAuthFlow,
	type ModrinthCredentials,
} from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'

export type { ModrinthAuthFlow, ModrinthCredentials }

export const login = (flow: ModrinthAuthFlow = 'sign-in', addAccount = false) =>
	Local.use((local) =>
		local.call(localAccounts.signInToModrinth, { body: { flow, add_account: addAccount } }),
	)

export const logout = Local.use((local) => local.call(localAccounts.signOutOfModrinth))

export const get = Local.use((local) => local.call(localAccounts.getActiveModrinthAccount))

export const getAll = Local.use((local) => local.call(localAccounts.listModrinthAccounts))

export const setActive = (userId: string) =>
	Local.use((local) => local.call(localAccounts.setActiveModrinthAccount, { body: userId }))

export const removeUser = (userId: string) =>
	Local.use((local) => local.call(localAccounts.removeModrinthAccount, { params: { id: userId } }))

export const cancelLogin = Local.use((local) => local.call(localAccounts.cancelModrinthSignIn))
