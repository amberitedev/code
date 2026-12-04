// `vp run approve`: what a person does in the App when `copal login` shows a code, for a stack
// whose App is not open.

import { cores as coresApi } from '@amberite/contracts/backend'

import { call } from './call.ts'
import { begin, FixtureError, type Runner, runtime } from './context.ts'
import { coreValue } from './stack.ts'

/**
 * Approves `code`, or the one the first Core shows, as `account`, or the stack's first App's.
 * Returns what it approved.
 */
export async function approve(
	runner: Runner,
	input: { readonly code?: string; readonly account?: string },
): Promise<{ readonly code: string; readonly account: string }> {
	begin(runner)
	const account = input.account ?? runtime().apps[0]?.name
	if (!account) throw new FixtureError('This stack has no App. Name an account with --as <name>.')
	const core = runtime().cores[0]
	const code =
		input.code ?? (core && coreValue(core.dataDir, 'SELECT code FROM pairing WHERE id = 1'))
	if (!code) {
		throw new FixtureError(
			core ? 'Core 1 shows no code. Run copal login first.' : 'This stack has no Core.',
		)
	}
	await call({ kind: 'account', name: account, id: '' }, coresApi.ApproveSignInCode, null, { code })
	return { code, account }
}
