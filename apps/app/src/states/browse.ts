import * as Effect from 'effect/Effect'

import { at, modpack, server, survival, vanilla, world } from './instances.ts'
import type { State } from './servers.ts'
import { still } from './world.ts'

/** A page off the instance's own, on the same made-up instances. */
const open = (path: string, over: Parameters<typeof world>[0] = {}): State => ({
	at: path,
	world: world(over),
})

/** Survival plays a server of Modrinth's, which decides what it can take. */
const playsServer = {
	survival: survival({ link: { _tag: 'ServerProject', projectId: 'AANobbMI' } }),
}

/** Survival plays the first server Browse lists, and its game runs. */
const running = {
	survival: survival({ link: { _tag: 'ServerProject', projectId: 'OgcNPs6n' } }),
	engine: {
		WatchProcesses: () =>
			still([
				{
					processId: 'game',
					instanceId: 'survival',
					instancePath: 'survival',
					instanceName: 'Cozy survival',
					startTime: at('2026-12-25T08:00:00Z'),
					stop: 'ask' as const,
				},
			]),
	},
}

/** Survival has that server in its list. */
const hasServer = {
	engine: {
		WatchInstanceWorlds: () =>
			still([server(0, 'Aero SMP', 'play.example.com', { projectId: 'OgcNPs6n' })]),
	},
}

export const takesProjects = {
	engine: {
		ListInstallCandidates: () =>
			Effect.succeed(
				[survival(), modpack, vanilla].map(({ id, name }, index) => ({
					id,
					name,
					icon_path: null,
					game_version: '1.21.1',
					loader: index === 2 ? ('vanilla' as const) : ('fabric' as const),
					update_channel: 'release' as const,
					installed: index === 1,
					compatible: index !== 2,
				})),
			),
	},
}

/** Each state of Browse, project and user pages, by the name `states.html` opens it with. */
export const BROWSE_STATES: Readonly<Record<string, State>> = {
	'browse-modpacks': open('/browse/modpack'),
	'browse-mods': open('/browse/mod', takesProjects),
	'browse-resourcepacks': open('/browse/resourcepack'),
	'browse-datapacks': open('/browse/datapack'),
	'browse-shaders': open('/browse/shader'),
	'browse-servers': open('/browse/server'),
	'browse-instance': open('/browse/mod?i=survival'),
	'browse-instance-shaders': open('/browse/shader?i=survival'),
	'browse-instance-vanilla': open('/browse/resourcepack?i=vanilla'),
	'browse-instance-server': open('/browse/mod?i=survival', playsServer),
	'browse-instance-worlds': open('/browse/server?i=survival'),
	'browse-servers-running': open('/browse/server', running),
	'browse-worlds-added': open('/browse/server?i=survival', hasServer),

	project: open('/project/sodium', takesProjects),
	'project-modpack': open('/project/fabulously-optimized'),
	'project-instance': open('/project/lithium?i=survival'),
	'project-instance-new': open('/project/ferrite-core?i=survival'),
	'project-versions': open('/project/sodium/versions'),
	'project-versions-instance': open('/project/sodium/versions?i=survival'),
	'versions-more': open('/project/fabric-api/versions'),
	'versions-server': open('/project/lithium/versions?i=running&core=home'),
	'project-version': open('/project/sodium/version/89KWO2YP'),
	'project-version-pack': open('/project/fabulously-optimized/version/N276l2ON'),
	'project-gallery': open('/project/complementary-reimagined/gallery'),
	'project-missing': open('/project/not-a-project-at-all'),
	'project-hypixel': open('/project/hypixel'),
	'project-server': open('/project/aero-server'),
	'project-server-other': open('/project/assembly-line-smp'),
	'project-organization': open('/project/terralith', takesProjects),
	'project-none-fits': open('/project/oculus?i=survival'),

	user: open('/user/jellysquid3'),
	'user-mods': open('/user/jellysquid3/mod'),
	'user-missing': open('/user/not-a-user-at-all-1234'),
	'user-empty': open('/user/saito1'),
	'user-more': open('/user/Prospector', takesProjects),
	'user-collections': open('/user/Prospector/collections'),
	'user-plugins': open('/user/kennytv'),
	'user-server': open('/user/naygimblett'),
	'user-official': open('/user/modrinth'),
	'user-pack': open('/user/robotkoer/modpacks'),
}
