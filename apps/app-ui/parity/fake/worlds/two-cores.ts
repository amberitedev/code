// The default world with a second Core on the account, so a new server asks which Core it goes on.

import type { World } from '../world.ts'
import defaultWorld from './default.ts'

const second = {
	id: '5b7c2a90-3f4e-4d1a-9c8b-2e6f0a1d7c43',
	name: 'BASEMENT-NAS',
	address: 'https://core1.amberite.test',
	cert_fingerprint: '9f1e3c5a7b2d4e6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7',
	public_address: null,
	version: '0.1.0',
	created: '2026-12-06T20:21:04.118Z',
	last_seen: '2026-12-06T20:21:04.203Z',
}

const { answers } = defaultWorld

export default {
	...defaultWorld,
	answers: {
		...answers,
		'backend.cores.ListCores': [
			{ answer: [...(answers['backend.cores.ListCores'][0]?.answer ?? []), second] },
		],
		'app.pairedCores.connectCore': [
			...answers['app.pairedCores.connectCore'],
			{
				body: {
					core_id: second.id,
					account: 'f18jiNB8',
					address: second.address,
					fingerprint: second.cert_fingerprint,
					introduced: null,
				},
				answer: { base: 'http://cores.amberite.test/1', reached: 'local', dialer: null },
			},
		],
		'core.core.CheckHealth': [
			...answers['core.core.CheckHealth'],
			{ core: 1, answer: { protocol: 2, version: '0.1.0', core_id: second.id } },
		],
		'core.core.ListServers': [...answers['core.core.ListServers'], { core: 1, answer: [] }],
	},
} satisfies World
