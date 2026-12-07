import type { JoinType } from '@amberite/contracts/backend'
import type { ErrorCode } from '@amberite/contracts/protocol'
import { makeBackend } from '@amberite/client-runtime/backend'
import { recorder } from '@amberite/client-runtime/testing'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { describe, expect, it } from 'vite-plus/test'

import {
	answeredUpdatePreview,
	setUnavailable,
	type SharedInstanceState,
	verifyOwner,
} from './shared-instance-context.ts'

const BACKEND = 'https://accounts.example'

/** Runs `verifyOwner` against a backend that answers the users request with `answer`. */
const verify = (answer: Response, otherAccount = false) => {
	const { sent, fetch } = recorder(() => answer)
	const backend = makeBackend({
		base: BACKEND,
		userAgent: 'test',
		session: Effect.succeed('session'),
		fetch,
	})
	return Effect.runPromise(
		verifyOwner(backend, { sharedInstanceId: 'share', userId: 'me', otherAccount }).pipe(
			Effect.map((answer) => ({
				answer,
				sent: sent.map((request) => `${request.method} ${request.url}`),
			})),
		),
	)
}

const users = (owner: string, join_type: JoinType = 'owner') =>
	Response.json({
		users: [{ id: owner, joined_at: null, join_type, last_played: null }],
		tokens: 0,
	})

const refused = (status: number, error: ErrorCode) =>
	Response.json({ error, description: '' }, { status })

describe('VerifySharedInstanceOwner', () => {
	it('asks the backend for the share users', async () => {
		expect(await verify(users('me'))).toEqual({
			answer: 'ok',
			sent: [`GET ${BACKEND}/v1/instances/share/users`],
		})
	})

	it.each([
		['another owner', users('them'), false, 'wrong_account'],
		['no owner listed', users('them', 'invite'), false, 'ok'],
		['a deleted share', refused(404, 'not_found'), false, 'missing'],
		['a refused account', refused(401, 'unauthorized'), false, 'wrong_account'],
		['an ended session', refused(401, 'invalid_credentials'), false, 'unknown'],
		['a server error', refused(500, 'internal_error'), false, 'unknown'],
		['a deleted share, linked to another account', refused(404, 'not_found'), true, 'missing'],
		['a refusal, linked to another account', refused(401, 'unauthorized'), true, 'unknown'],
	] as const)('answers %s with %s', async (_, answer, otherAccount, expected) => {
		expect((await verify(answer, otherAccount)).answer).toBe(expected)
	})
})

const state = (lastRole: SharedInstanceState['lastRole']): SharedInstanceState => ({
	forcedUnavailableReason: null,
	ownerProblem: null,
	lastRole,
})

describe('setUnavailable', () => {
	it('shows a gone share to its owner as no longer shared', () => {
		expect(setUnavailable(state('owner'), 'deleted')).toEqual({
			forcedUnavailableReason: null,
			ownerProblem: 'missing',
			lastRole: 'owner',
		})
	})

	it('keeps a quarantine, and every reason for a member', () => {
		expect(setUnavailable(state('owner'), 'quarantined').forcedUnavailableReason).toBe(
			'quarantined',
		)
		expect(setUnavailable(state('member'), 'access_revoked')).toEqual({
			forcedUnavailableReason: 'access_revoked',
			ownerProblem: null,
			lastRole: 'member',
		})
	})

	it('clears the owner problem once the share is available', () => {
		expect(
			setUnavailable({ ...state('owner'), ownerProblem: 'wrong_account' }, null).ownerProblem,
		).toBe(null)
	})
})

describe('answeredUpdatePreview', () => {
	const failed = (code: ErrorCode) => AsyncResult.fail(ApiCallError.of(403, code, ''))

	it('turns an unavailable share into the availability state, without a notification', () => {
		expect(
			answeredUpdatePreview(
				state('member'),
				failed('shared_instance_access_revoked'),
				AsyncResult.initial(),
				false,
			),
		).toEqual({
			state: { ...state('member'), forcedUnavailableReason: 'access_revoked' },
			notify: false,
		})
	})

	it('notifies a first failure only outside a launch check', () => {
		const first = answeredUpdatePreview(
			state('member'),
			failed('internal_error'),
			AsyncResult.initial(),
			false,
		)
		expect(first.notify).toBe(true)
		const again = answeredUpdatePreview(
			state('member'),
			failed('internal_error'),
			failed('internal_error'),
			false,
		)
		expect(again.notify).toBe(false)
		const checking = answeredUpdatePreview(
			state('member'),
			failed('internal_error'),
			AsyncResult.initial(),
			true,
		)
		expect(checking.notify).toBe(false)
	})

	it('clears a forced reason once the preview loads', () => {
		expect(
			answeredUpdatePreview(
				{ ...state('member'), forcedUnavailableReason: 'deleted' },
				AsyncResult.success(null),
				AsyncResult.initial(),
				false,
			).state.forcedUnavailableReason,
		).toBe(null)
	})
})
