// Minecraft versions as Modrinth lists them, newest first, cut to the latest few of each kind.

import type { ResponseOf } from '../../routes.ts'

export default [
	{ version: '26.4-rc-1', version_type: 'snapshot', date: '2026-12-03T12:29:10Z', major: false },
	{ version: '26.4-pre-3', version_type: 'snapshot', date: '2026-12-01T13:01:32Z', major: false },
	{ version: '26.4-pre-2', version_type: 'snapshot', date: '2026-11-27T10:00:38Z', major: false },
	{ version: '26.3', version_type: 'release', date: '2026-09-15T11:23:02Z', major: true },
	{ version: '26.2', version_type: 'release', date: '2026-06-16T12:03:33Z', major: true },
	{ version: '26.1.2', version_type: 'release', date: '2026-04-09T10:12:23Z', major: true },
	{ version: '26.1.1', version_type: 'release', date: '2026-04-01T09:06:36Z', major: true },
	{ version: '26.1', version_type: 'release', date: '2026-03-24T12:11:04Z', major: true },
	{ version: '1.21.11', version_type: 'release', date: '2025-12-09T12:23:30Z', major: true },
	{ version: '1.21.10', version_type: 'release', date: '2025-10-07T09:17:23Z', major: true },
	{ version: '1.21.9', version_type: 'release', date: '2025-09-30T11:58:43Z', major: true },
	{ version: '1.21.8', version_type: 'release', date: '2025-07-17T12:04:02Z', major: true },
	{ version: '1.21.7', version_type: 'release', date: '2025-06-30T09:32:16Z', major: true },
	{ version: '1.21.6', version_type: 'release', date: '2025-06-17T11:10:28Z', major: true },
	{ version: '1.21.5', version_type: 'release', date: '2025-03-25T12:14:58Z', major: true },
	{ version: 'b1.8.1', version_type: 'beta', date: '2011-09-18T22:00:00Z', major: false },
	{ version: 'a1.2.6', version_type: 'alpha', date: '2010-12-02T22:00:00Z', major: false },
] satisfies ResponseOf<'engine.tags.GetGameVersionTags'>
