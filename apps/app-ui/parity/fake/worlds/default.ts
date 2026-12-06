// The world every state starts from: a fresh App with no instances, servers or friends, as the default fixture leaves it.
// Bulky Modrinth data lives in ./reference. A feature's world extends this (see the PORTING guide).

import type { World } from '../world.ts'
import gameVersions from './reference/gameVersions.ts'
import * as launcherMeta from './reference/launcherMeta.ts'
import loaders from './reference/loaders.ts'
import skins from './reference/skins.ts'

export default {
	now: 1796593680000,
	answers: {
		'app.boot.getBoot': [
			{
				answer: {
					version: '1.0.0-local',
					platform: 'windows',
					os_version: '10.0.26200',
					dev: true,
					updates_enabled: false,
					disable_mouseover: false,
					backend_url: 'https://backend.amberite.test',
				},
			},
		],
		'app.settings.getSandboxUnavailableReason': [
			{
				answer: null,
			},
		],
		'app.settings.getSettings': [
			{
				answer: {
					max_concurrent_downloads: 10,
					max_concurrent_writes: 10,
					theme: 'cocoa',
					locale: 'en-US',
					default_page: 'Home',
					collapsed_navigation: true,
					hide_nametag_skins_page: false,
					advanced_rendering: true,
					native_decorations: false,
					toggle_sidebar: false,
					sync_theme_across_devices: true,
					sync_behavior_across_devices: true,
					sync_features_across_devices: true,
					show_files_tab_in_instances: true,
					show_worlds_tab_in_instances: true,
					show_screenshots_tab_in_instances: false,
					show_skin_selector_in_sidebar: true,
					show_jump_in: true,
					always_show_copy_details: false,
					hide_installed_modpacks: false,
					advanced_filters_collapsed: true,
					dismissed_photosensitivity_filter_warning: false,
					friends_active_collapsed: false,
					friends_online_collapsed: false,
					friends_offline_collapsed: true,
					friends_pending_collapsed: true,
					telemetry: false,
					discord_rpc: true,
					personalized_ads: true,
					extra_launch_args: [],
					custom_env_vars: [],
					memory: {
						maximum: 4096,
					},
					force_fullscreen: false,
					game_resolution: [854, 480],
					hide_on_process_start: false,
					refocus_on_game_close: false,
					compact_instance_cards: false,
					show_play_time: true,
					warn_on_unknown_modpacks: true,
					skip_non_essential_warnings: false,
					hooks: {
						pre_launch: '',
						wrapper: '',
						post_exit: '',
					},
					sandbox: {
						mode: 'never',
						allow_network: true,
						allow_downloads: true,
						allow_documents: false,
						extra_paths: [],
					},
					custom_dir: 'D:\\worktrees\\amberite\\t3-3e54d62e-c775afc9310b121c\\.data\\apps\\1',
					prev_custom_dir: 'D:\\worktrees\\amberite\\t3-3e54d62e-c775afc9310b121c\\.data\\apps\\1',
					developer_mode: false,
					feature_flags: {},
					skipped_update: null,
					pending_update_toast_for_version: null,
					auto_download_updates: null,
					version: 3,
				},
			},
		],
		'app.localAccounts.getActiveModrinthAccount': [
			{
				answer: {
					session: 'mra_PbfmcOe1nKpdem6yi0IH0TIhYfWys10aQ7Vwn7HskG2D6md2m86J77OX4Hmh',
					expires: '2026-12-20T20:19:36Z',
					user_id: 'f18jiNB8',
					active: true,
				},
			},
		],
		'engine.tags.GetLoaderTags': [
			{
				answer: loaders,
			},
		],
		'app.onboarding.getOnboardingChecklist': [
			{
				answer: {
					has_created_instance: true,
					has_logged_into_minecraft: false,
					has_logged_into_modrinth: true,
					show_checklist: true,
				},
			},
		],
		'engine.tags.GetGameVersionTags': [
			{
				answer: gameVersions,
			},
		],
		'backend.cores.ListCores': [
			{
				answer: [
					{
						id: 'd3ef1034-204a-44fd-bc5d-ca36992490b9',
						name: 'ILAIDESKTOP',
						address: 'https://core0.amberite.test',
						cert_fingerprint: '22aeac6f9a16fe3200eb071647bc6a9c1e6a9b09815f54a7182dc517a90de784',
						public_address: null,
						version: '0.1.0',
						created: '2026-12-06T20:19:36.551Z',
						last_seen: '2026-12-06T20:19:36.632Z',
					},
				],
			},
		],
		'app.syncedOptions.getGlobalSyncedOptions': [
			{
				answer: {
					game_options: true,
					command_history: true,
					multiplayer_servers: true,
					creative_hotbars: true,
					screenshots: true,
					resource_packs: false,
					data_packs: false,
				},
			},
		],
		'engine.java.GetSystemMemory': [
			{
				answer: 16674816,
			},
		],
		'engine.instances.ListInstances': [
			{
				answer: [
					{
						id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						path: 'Survival',
						install_stage: 'installed',
						launcher_feature_version: 'migrated_launch_hooks',
						name: 'Survival',
						icon_path: null,
						icon_config: null,
						game_version: '1.21.1',
						protocol_version: 767,
						loader: 'fabric',
						loader_version: '0.20.1',
						link: null,
						shared_instance: {
							id: '784ec1b1-3d5f-4ef3-a65e-3e465739777e',
							role: 'owner',
							manager_id: null,
							server_manager_name: null,
							server_manager_icon_url: null,
							linked_user_id: 'f18jiNB8',
							status: 'up_to_date',
							applied_version: 1,
							latest_version: 1,
							restored_from_remote: false,
						},
						quarantined: false,
						launch_blocked: false,
						content_locked: false,
						update_channel: 'release',
						created: '2026-12-06T20:19:37Z',
						modified: '2026-12-06T20:19:41Z',
						last_played: null,
						submitted_time_played: 0,
						recent_time_played: 0,
						java_path: null,
						extra_launch_args: null,
						custom_env_vars: null,
						memory: null,
						force_fullscreen: null,
						game_resolution: null,
						hooks: {
							pre_launch: '',
							wrapper: '',
							post_exit: '',
						},
						sandbox: {
							mode: null,
							allow_network: null,
							allow_downloads: null,
							allow_documents: null,
							extra_paths: null,
						},
						visible_tabs: {
							files: true,
							worlds: true,
							screenshots: false,
						},
					},
				],
			},
		],
		'app.instanceGroups.listInstanceGroupMemberships': [
			{
				answer: {},
			},
		],
		'app.syncedOptions.listInstancesSyncedOptions': [
			{
				answer: {
					'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2': {
						game_options: true,
						command_history: true,
						multiplayer_servers: true,
						creative_hotbars: true,
						screenshots: true,
						resource_packs: true,
						data_packs: true,
					},
				},
			},
		],
		'app.syncedPacks.listSyncedPacks': [
			{
				query: {
					project_type: 'resourcepack',
				},
				answer: [],
			},
		],
		'app.gameOptions.getSyncedGameOptions': [
			{
				answer: {
					summary_revision: '5547ba4f0360a0456dc1c80e86f87bc9f5f510ec',
					canonical_revision: 0,
					catalog_revision: 6,
					total_participating: 1,
					categories: [
						{
							id: 'custom',
							is_custom: true,
						},
					],
					settings: [],
				},
			},
		],
		'app.syncedOptions.getInitializedSyncedOptions': [
			{
				answer: {
					game_options: false,
					command_history: true,
					multiplayer_servers: false,
					creative_hotbars: true,
					screenshots: true,
					resource_packs: true,
					data_packs: false,
				},
			},
		],
		'engine.loadingBars.ListLoadingBars': [
			{
				answer: {},
			},
		],
		'app.localAccounts.getDefaultMinecraftAccount': [
			{
				answer: null,
			},
		],
		'app.gameOptions.listGameOptionsSources': [
			{
				answer: [
					{
						source_id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						instance_id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						name: 'Survival',
						icon_path: null,
						game_version: '1.21.1',
						eligible: false,
						disabled_reason: 'missing_options_file',
						recognized_setting_count: 0,
						custom_setting_count: 0,
					},
				],
			},
		],
		'app.syncedOptions.listSyncedServers': [
			{
				answer: [],
			},
		],
		'app.localAccounts.checkMinecraftReachable': [
			{
				answer: undefined,
			},
		],
		'app.desktop.getOpeningCommand': [
			{
				answer: null,
			},
		],
		'app.pairedCores.connectCore': [
			{
				body: {
					core_id: 'd3ef1034-204a-44fd-bc5d-ca36992490b9',
					account: 'f18jiNB8',
					address: 'https://core0.amberite.test',
					fingerprint: '22aeac6f9a16fe3200eb071647bc6a9c1e6a9b09815f54a7182dc517a90de784',
					introduced: null,
				},
				answer: {
					base: 'http://cores.amberite.test/0',
					reached: 'local',
					dialer: null,
				},
			},
		],
		'engine.processes.ListProcesses': [
			{
				answer: [],
			},
		],
		'app.localAccounts.listMinecraftAccounts': [
			{
				answer: [],
			},
		],
		'engine.installs.ListInstallJobs': [
			{
				query: {
					include_finished: true,
				},
				answer: [
					{
						content_count: null,
						job_id: '997794ce-99dc-4167-a83e-25d000bcd0c1',
						instance_id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						kind: 'create_instance',
						status: 'succeeded',
						paused: false,
						canceling: false,
						can_pause: false,
						can_cancel: false,
						target: {
							type: 'new_instance',
							instance_id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						},
						phase: 'finalizing',
						progress: null,
						details: {
							type: 'empty',
						},
						display: {
							title: 'Survival',
							icon: null,
						},
						error: null,
						rollback_error: null,
						created: '2026-12-06T20:19:37+00:00',
						modified: '2026-12-06T20:19:41+00:00',
						finished: '2026-12-06T20:19:41+00:00',
					},
				],
			},
		],
		'engine.cache.GetCachedUser': [
			{
				params: {
					id: 'f18jiNB8',
				},
				query: {
					cacheBehaviour: 'bypass',
				},
				answer: {
					id: 'f18jiNB8',
					username: 'alice',
					avatar_url: null,
					bio: null,
					created: '2026-12-06T20:19:35.131Z',
					role: 'developer',
					badges: 0,
				},
			},
		],
		'core.core.CheckHealth': [
			{
				core: 0,
				answer: {
					protocol: 2,
					version: '0.1.0',
					core_id: 'd3ef1034-204a-44fd-bc5d-ca36992490b9',
				},
			},
		],
		'engine.instances.GetInstances': [
			{
				query: {
					ids: '["local:a3908b45-849e-4ee2-8a7c-094fb2c821a2"]',
				},
				answer: [
					{
						id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
						path: 'Survival',
						install_stage: 'installed',
						launcher_feature_version: 'migrated_launch_hooks',
						name: 'Survival',
						icon_path: null,
						icon_config: null,
						game_version: '1.21.1',
						protocol_version: 767,
						loader: 'fabric',
						loader_version: '0.20.1',
						link: null,
						shared_instance: {
							id: '784ec1b1-3d5f-4ef3-a65e-3e465739777e',
							role: 'owner',
							manager_id: null,
							server_manager_name: null,
							server_manager_icon_url: null,
							linked_user_id: 'f18jiNB8',
							status: 'up_to_date',
							applied_version: 1,
							latest_version: 1,
							restored_from_remote: false,
						},
						quarantined: false,
						launch_blocked: false,
						content_locked: false,
						update_channel: 'release',
						created: '2026-12-06T20:19:37Z',
						modified: '2026-12-06T20:19:41Z',
						last_played: null,
						submitted_time_played: 0,
						recent_time_played: 0,
						java_path: null,
						extra_launch_args: null,
						custom_env_vars: null,
						memory: null,
						force_fullscreen: null,
						game_resolution: null,
						hooks: {
							pre_launch: '',
							wrapper: '',
							post_exit: '',
						},
						sandbox: {
							mode: null,
							allow_network: null,
							allow_downloads: null,
							allow_documents: null,
							extra_paths: null,
						},
						visible_tabs: {
							files: true,
							worlds: true,
							screenshots: false,
						},
					},
				],
			},
		],
		'app.skins.listSkins': [
			{
				answer: skins,
			},
		],
		'app.instanceGroups.listInstanceGroups': [
			{
				answer: [
					{
						id: 'group:favorites',
						name: 'Favorites',
					},
				],
			},
		],
		'app.library.listRecentWorlds': [
			{
				query: {
					limit: 5,
					display_statuses: '["normal","favorite"]',
				},
				answer: [],
			},
		],
		'app.localSharing.canUseSharedInstances': [
			{
				answer: true,
			},
		],
		'app.localAccounts.listModrinthAccounts': [
			{
				answer: [
					{
						session: 'mra_PbfmcOe1nKpdem6yi0IH0TIhYfWys10aQ7Vwn7HskG2D6md2m86J77OX4Hmh',
						expires: '2026-12-20T20:19:36Z',
						user_id: 'f18jiNB8',
						active: true,
					},
				],
			},
		],
		'app.library.listHiddenInstances': [
			{
				answer: [],
			},
		],
		'app.friends.listFriends': [
			{
				answer: [
					{
						id: 'GWULxKvO',
						friend_id: 'f18jiNB8',
						accepted: true,
						created: '2026-12-06T20:19:37.634Z',
					},
				],
			},
		],
		'app.localSharing.getCachedSharedLibrary': [
			{
				answer: [],
			},
		],
		'app.skins.renderSkinHead': [
			{
				body: {
					texture_key: '31f477eb1a7beee631c2ca64d06f8f68fa93a3386d04452ab27f43acdf1b60cb',
					name: 'Steve',
					section: 'Default skins',
					variant: 'CLASSIC',
					cape_id: null,
					texture:
						'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAE5klEQVR4Xu1aMWsUQRgVVJCAoIIgglaJBG2UGIKCOU0hJHZKijRBsAnaWSjaiNjESgtTpT0bmxQWNvkJ+U9n3ube8ubNt7e5xOzdxX3wmNmZb/fmvflmdtm9M2dqcOfmxR44N325KFnn8ecXDwbSrzdxoODO7auleNTdgHfP5hKeKgNUsJff1zqZeBJ9fr2Jg4vW9Ef5Xxiga9+XAkRWLYFTYYDOuGYDxIMU6psf2r6tL54OA3wPUEIkBFeVfr2Jg4r2DRGk2OWZSwnZ7tcbO2hqU9j0tQtJyjMLlGqCnqPX0WtEcSh9PI0jGiBIIVpX8V7yvEg04/z6aPPxNA4V4QNm2/ar5d7vD+u9P1/eFOWvt2tF2/2ZK1ksyGO2aZ0msM3H0zg4IB2oziSEQjCEUzyJvkhUdE3WGc9jH0/j0IGxxC0M4iACQoHnj76WolEHcIwYtOGc6Fo0NDJoLAzwGaIgJWf89eO7BTUDlBTlM6/7gxqCYx9P4+BAUHLmeQ//8XKxfKDBre390nzBpRtTSQxvecwEvaYb4Mc+nsbBpzYV7yaghGiYwJKiaZCey+vpk+Gt61MJ2e7jGTke3vvaUy4sLBScnZ0t6PEZ9vbK5aHGog19fn2nXy7Dzk6vZLebLNHiN44LHxCF0wiPz7AvUsWrCSdhgO5H+B0PHxo+oKNkwEkbMLW7mxkwVhlwoktgX3S0BI6cAU/mt3sgfhzl04c/S7KNJan957a2EurMYFCl+P7Aq+LBpF2FiuCSbPv0KaWfUwcKPKwB2g9isOc3NwuWgvpCmZbeHsUnIr2N7S4ehOiNjQPSAI2rwyCBnh3eD0LI2Y8fC6Je/nC/9DaPdxPcrEwQ2T3ImNAAPacOgwRWGaB1iiHrBHl8IoyiVISnuJPi1QRlHVwgj6M27SNdUDLjZoDOfmRAtva7B5scyQ1Vy4h6juvN4Ab4DEeG6LGndGlAX4gb4PGeIaX4/rHe4nTH1zYVrfHF5luHyABfBoP6KYr0FNZZ9dgo3s+NRKkRkQFad70ZKKxKYJ0BGKSKKTJAZ5TZ0Bfk8aEBEh8ZoEaoASg9xvVm8PRW4UqPIylIxVG4i2OMxyUGiHjE6Ky6OBqgRniM682wsrLSA31zczLOqaIiM1Sgx5YGiGgVD6pYFxeZ4P2uNwMebzudTiJqdXU1E4oYj0Vdl4gapplDIyjMY3T5aAwyscoAzQw3QGNdbwY+41OcC6TwKA51NYDUZcSSM+rxvtcwhu0qxkWCfmv0GNfbokWLFi1atJgc4AVoFf3xmU+dSUyLFi1atGjRokVT8FdpQ39c1XeE+/S3QB4+dnADhv68bgbwTc+hX3GNGm7AUTOAj7qaARNpwLEyYL+uGTCWS0Df/vpLTu/TfsZkHzODbwS6JDKOGocRyWzwPjD5wqsGDDJB20YNNwClG6D9dQaUH0uqBLsho4YLdJHer22FAXXf9+uoWdI3xt8bVPGfGOjieRy1aR/p3/b9Q4d/8FCiz8fTOKoE+2xrv8arGL3f687vt8Kxui1GAuuWgNINGCRc+1j38TQOF4gyMiAyB4xS3YW7AUofT+Pw9PeZ1vZomURr3EUOygofT+Pgl2QKrKJ/bifrxFcJHxsD+LlcRQ3z/4LIABfsx9rm42kc0f8GVCCFR3GoQ0jVPuBZEfX5eIbFX3srPNN8aUvJAAAAAElFTkSuQmCC',
					source: 'default',
					is_equipped: true,
				},
				answer:
					'D:\\worktrees\\amberite\\t3-3e54d62e-c775afc9310b121c\\.data\\apps\\1\\caches\\skin-renders\\155b6bee1e448634b7821608cc7477e82065d05f8b3553fb667c263960050817.png',
			},
		],
		'core.core.ListServers': [
			{
				core: 0,
				answer: [],
			},
		],
		'engine.processes.ListInstanceProcesses': [
			{
				params: {
					id: 'local:a3908b45-849e-4ee2-8a7c-094fb2c821a2',
				},
				answer: [],
			},
		],
		'engine.cache.GetCachedUsers': [
			{
				body: {
					ids: ['f18jiNB8'],
				},
				answer: [
					{
						id: 'f18jiNB8',
						username: 'alice',
						avatar_url: null,
						bio: null,
						created: '2026-12-06T20:19:35.131Z',
						role: 'developer',
						badges: 0,
					},
				],
			},
			{
				body: {
					ids: ['GWULxKvO'],
				},
				answer: [
					{
						id: 'GWULxKvO',
						username: 'bob',
						avatar_url: null,
						bio: null,
						created: '2026-12-06T20:19:35.462Z',
						role: 'developer',
						badges: 0,
					},
				],
			},
		],
		'app.friends.listFriendStatuses': [
			{
				answer: [
					{
						user_id: 'GWULxKvO',
						profile_name: null,
						last_update: '2026-12-06T20:19:36.465Z',
					},
				],
			},
		],
		'backend.social.ListUserNotifications': [
			{
				params: {
					id: 'f18jiNB8',
				},
				answer: [],
			},
		],
		'backend.sharing.ListSharedInstances': [
			{
				query: {
					user: 'f18jiNB8',
					include_joined: true,
				},
				answer: ['784ec1b1-3d5f-4ef3-a65e-3e465739777e'],
			},
		],
		'app.localSharing.setCachedSharedLibrary': [
			{
				body: [],
				answer: undefined,
			},
		],
	},
	external: {
		'GET https://api.modrinth.com/_internal/campaign/pride-26': {
			status: 404,
			type: 'application/json',
			body: '{"error":"not_found","description":"the requested campaign was not found"}',
		},
		'GET https://api.modrinth.com/cdn-cgi/trace': {
			status: 200,
			type: 'text/plain',
			body: 'loc=US\n',
		},
		'GET https://api.modrinth.com/appCriticalAnnouncement.json?version=1.0.0-local': {
			status: 404,
			type: 'application/json',
			body: '{"error":"not_found","description":"the requested route does not exist"}',
		},
		'GET https://backend.amberite.test/v3/user/f18jiNB8/preferences': {
			status: 200,
			type: 'application/json',
			body: '{"appearance":{"auto":false,"theme":"cocoa"},"behavior":{"minimize_app":false,"refocus_on_game_close":false,"hide_right_sidebar":false,"show_jump_in":true,"compact_instance_cards":false,"show_play_time":true,"hide_nametag":false,"show_all_screenshots":true,"show_files_tab_in_instances":true,"show_worlds_tab_in_instances":true,"show_screenshots_tab_in_instances":false,"show_skin_selector_in_sidebar":true,"quick_instance_count":20,"warn_on_unknown_modpacks":true,"skip_non_essential_warnings":false},"localization":{"locale":"en-US"},"layouts":{"mods":"grid","plugins":"grid","datapacks":"grid","shaders":"grid","resourcepacks":"grid","modpacks":"grid","servers":"grid","users":"grid"},"sidebars":{"right_aligned_search":false,"left_aligned_content":false},"social":{"friend_privacy":"everyone","shared_instances_privacy":"friends"}}',
		},
		'GET https://launcher-meta.modrinth.com/forge/v0/manifest.json': {
			status: 200,
			type: 'application/json',
			body: launcherMeta.forge,
		},
		'GET https://launcher-meta.modrinth.com/neo/v0/manifest.json': {
			status: 200,
			type: 'application/json',
			body: launcherMeta.neo,
		},
		'GET https://launcher-meta.modrinth.com/fabric/v0/manifest.json': {
			status: 200,
			type: 'application/json',
			body: launcherMeta.fabric,
		},
		'GET https://launcher-meta.modrinth.com/quilt/v0/manifest.json': {
			status: 404,
			type: 'text/html',
			body: '<!doctype html><title>Not found</title>',
		},
		'GET https://fill.papermc.io/v3/projects/paper': {
			status: 200,
			type: 'application/json',
			body: '{"project":{"id":"paper","name":"Paper"},"versions":{"26.4":["26.4-rc-1"],"26.3":["26.3","26.3-rc-3"],"26.2":["26.2","26.2-rc-2"],"26.1":["26.1.2","26.1.1"],"1.21":["1.21.11","1.21.11-rc3","1.21.11-rc2","1.21.11-rc1","1.21.11-pre5","1.21.11-pre4","1.21.11-pre3","1.21.10","1.21.9","1.21.9-rc1","1.21.9-pre4","1.21.9-pre3","1.21.9-pre2","1.21.8","1.21.7","1.21.6","1.21.5","1.21.4","1.21.3","1.21.1","1.21"],"1.20":["1.20.6","1.20.5","1.20.4","1.20.2","1.20.1","1.20"],"1.19":["1.19.4","1.19.3","1.19.2","1.19.1","1.19"],"1.18":["1.18.2","1.18.1","1.18"],"1.17":["1.17.1","1.17"],"1.16":["1.16.5","1.16.4","1.16.3","1.16.2","1.16.1"],"1.15":["1.15.2","1.15.1","1.15"],"1.14":["1.14.4","1.14.3","1.14.2","1.14.1","1.14"],"1.13":["1.13.2","1.13.1","1.13","1.13-pre7"],"1.12":["1.12.2","1.12.1","1.12"],"1.11":["1.11.2"],"1.10":["1.10.2"],"1.9":["1.9.4"],"1.8":["1.8.8"],"1.7":["1.7.10"]}}',
		},
	},
	appEvents: [
		{
			type: 'engine_started',
			payload: {
				error: null,
			},
		},
	],
	coreEvents: {},
} satisfies World
