import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import workflow from '../.github/workflows/dev-programs.yml?raw'
import { programsBuild } from '../packages/prewarm/src/index.ts'
import {
	appTabUrl,
	createRuntimeEnvironment,
	createSharedSpecs,
	createStackSpecs,
	findFirstAvailableOffset,
	isBrowserAllowedPort,
	parseInput,
	terminalCommand,
	portsForOffset,
	readStackShape,
	resolveStartOffset,
} from './dev-runner.ts'

describe('dev runner ports', () => {
	it('keeps the documented ports in the primary checkout', () => {
		expect(
			resolveStartOffset({
				primaryPath: '/repo',
				worktreePath: '/repo',
			}),
		).toEqual({ offset: 0, source: 'primary checkout' })
		expect(portsForOffset(0)).toEqual({
			app: 1420,
			backend: 8787,
			core: 16662,
		})
	})

	it('gives a worktree a stable non-zero offset', () => {
		const first = resolveStartOffset({
			primaryPath: '/repo',
			worktreePath: '/repo-worktrees/feature',
		})
		const second = resolveStartOffset({
			primaryPath: '/repo',
			worktreePath: '/repo-worktrees/feature',
		})

		expect(first).toEqual(second)
		expect(first.offset).toBeGreaterThan(0)
	})

	it('honours explicit offsets and named development instances', () => {
		expect(
			resolveStartOffset({
				explicitOffset: '42',
				primaryPath: '/repo',
				worktreePath: '/repo',
			}),
		).toEqual({ offset: 42, source: 'PORT_OFFSET=42' })

		const named = resolveStartOffset({
			devInstance: 'design-review',
			primaryPath: '/repo',
			worktreePath: '/repo',
		})
		expect(named.offset).toBeGreaterThan(0)
		expect(named.source).toBe('hashed DEV_INSTANCE=design-review')
	})

	it('rejects invalid explicit offsets', () => {
		expect(() =>
			resolveStartOffset({
				explicitOffset: '-1',
				primaryPath: '/repo',
				worktreePath: '/repo',
			}),
		).toThrow('PORT_OFFSET must be a non-negative integer')
	})

	it('moves the complete stack together when a port is occupied', async () => {
		const checked: number[] = []
		const offset = await findFirstAvailableOffset({
			checkPort: async (port) => {
				checked.push(port)
				return port !== 1420
			},
			startOffset: 0,
		})

		expect(offset).toBe(1)
		expect(checked).toContain(1420)
		expect(portsForOffset(offset)).toEqual({
			app: 1421,
			backend: 8788,
			core: 16663,
		})
	})

	it('skips ports blocked by browsers', () => {
		expect(isBrowserAllowedPort(6000)).toBe(false)
		expect(isBrowserAllowedPort(16662)).toBe(true)
	})
})

describe('dev runner environment', () => {
	it('owns runtime URLs and removes ambient host and port overrides', () => {
		const env = createRuntimeEnvironment({
			baseEnv: {
				HOST: 'example.com',
				PORT: '9999',
				SHARED: 'kept',
			},
			ports: portsForOffset(3),
		})

		expect(env.HOST).toBeUndefined()
		expect(env.PORT).toBeUndefined()
		expect(env.SHARED).toBe('kept')
		expect(env.ACCOUNT_API_URL).toBe('http://127.0.0.1:8790')
	})
})

describe('dev runner programs', () => {
	it('are built by CI again when anything their build reads changes', () => {
		const watched = [...workflow.matchAll(/^ +- '?([^'\s]+)'?$/gm)].map(([, path]) => path)
		const missing = programsBuild(
			{ primary: process.cwd(), worktree: process.cwd() },
			{},
		).inputs.filter(
			(input) => ![input, `${input}/**`, `**/${input}`].some((path) => watched.includes(path)),
		)
		expect(missing).toEqual([])
	})

	it('checks the ports of the frontend, the backend and the first Core', async () => {
		const checked: number[] = []
		await findFirstAvailableOffset({
			checkPort: async (port) => {
				checked.push(port)
				return true
			},
			startOffset: 0,
		})
		expect(checked).toEqual([1420, 8787, 16662])
	})
})

describe('dev runner stack', () => {
	const paths = {
		appsData: `${process.cwd()}/.data/apps`,
		coresData: `${process.cwd()}/.data/cores`,
		data: `${process.cwd()}/.data`,
		primary: process.cwd(),
		runtime: `${process.cwd()}/.data/runtime.json`,
		stack: `${process.cwd()}/.data/stack.json`,
		worktree: process.cwd(),
	}

	it('reads the mode, fixture and options of dev', () => {
		expect(parseInput([])).toEqual({
			fixture: undefined,
			held: false,
			hideWindows: false,
			openTabs: false,
			mode: 'all',
			apps: 1,
		})
		expect(parseInput(['--hide-windows', '--open-tabs', 'backend'])).toEqual({
			fixture: 'backend',
			held: false,
			hideWindows: true,
			openTabs: true,
			mode: 'all',
			apps: Infinity,
		})
		expect(parseInput(['core', 'default'])).toMatchObject({ mode: 'core', fixture: 'default' })
		expect(parseInput(['app', '--apps', '2'])).toMatchObject({ mode: 'app', apps: 2 })
		expect(parseInput(['--apps', 'all'])).toMatchObject({ apps: Infinity })
		expect(() => parseInput(['--apps', 'two'])).toThrow('--apps takes a count or all')
		expect(parseInput(['--held', '--hide-windows'])).toMatchObject({ held: true })
		expect(() => parseInput(['--nope'])).toThrow('Unknown option --nope')
		expect(() => parseInput(['default', 'backend'])).toThrow('one fixture')
		expect(() => parseInput(['--held', 'default'])).toThrow('takes no fixture')
	})

	it('keeps a fixture path with spaces as one argument in the opened terminal', () => {
		expect(terminalCommand('C:/code', ['core', 'C:/my fixtures/a.ts'], 'win32').command).toBe(
			'vp run dev core "C:/my fixtures/a.ts"',
		)
		expect(terminalCommand("/home/o'neil/code", ['/my fixtures/a.ts'], 'darwin').shell).toBe(
			String.raw`cd '/home/o'\''neil/code' && vp run dev '/my fixtures/a.ts'`,
		)
	})

	it('reads the stack a fixture wrote', () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'dev-runner-'))
		const file = NodePath.join(scratch, 'stack.json')
		try {
			expect(readStackShape(file)).toBeUndefined()
			const shape = { apps: [{ name: 'alice' }, { name: 'bob' }], cores: 2, id: 'one' }
			NodeFS.writeFileSync(file, JSON.stringify(shape))
			expect(readStackShape(file)).toEqual(shape)
			NodeFS.writeFileSync(file, JSON.stringify({ apps: ['alice'], cores: 1, id: 'two' }))
			expect(() => readStackShape(file)).toThrow('is not a stack file')
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})

	it('gives each App and Core isolated persistent state', () => {
		const specs = createStackSpecs({
			branch: 'feature',
			corePorts: [16662, 50010],
			env: { MODRINTH_API_URL: 'https://api.example/v2/' },
			hidden: (label) => label !== 'app:1',
			paths,
			ports: portsForOffset(0),
			shape: { apps: [{ name: 'alice' }, { name: 'bob' }], cores: 2, id: 'one' },
		})

		expect(specs.map((spec) => spec.label)).toEqual(['core:1', 'core:2', 'app:1', 'app:2'])
		const apps = specs.filter((spec) => spec.label.startsWith('app:'))
		for (const [app, name] of [
			[apps[0]!, 'alice'],
			[apps[1]!, 'bob'],
		] as const) {
			// Ports reach the App when it starts, so one build serves every checkout. Each App's
			// page has its own host, where its tab finds it on the shared frontend.
			expect(JSON.parse(app.args.at(-1)!)).toMatchObject({
				backendUrl: 'http://127.0.0.1:8787',
				devUrl: `http://${name}.localhost:1420`,
			})
			expect(JSON.stringify(app.program)).not.toContain('1420')
		}
		const cores = specs.filter((spec) => spec.label.startsWith('core:'))
		expect(apps[0]!.program).toMatch(/^amberite-app/)
		expect(cores[0]!.program).toMatch(/^copal/)
		const cwd = process.cwd().replaceAll('\\', '/')
		// A folder is numbered by place in the stack, whatever the fixture calls its account.
		expect(apps.map((spec) => spec.env.AMBERITE_CONFIG_DIR?.replaceAll('\\', '/'))).toEqual([
			`${cwd}/.data/apps/1`,
			`${cwd}/.data/apps/2`,
		])
		expect(cores.map((spec) => spec.env.CORE_DATA_DIR?.replaceAll('\\', '/'))).toEqual([
			`${cwd}/.data/cores/1`,
			`${cwd}/.data/cores/2`,
		])
		expect(cores.map((spec) => spec.env.PORT)).toEqual(['16662', '50010'])
		expect(apps.map((spec) => JSON.parse(spec.args.at(-1)!).username)).toEqual(['alice', 'bob'])
		// Only the App the person asked for shows its window.
		expect(apps.map((spec) => JSON.parse(spec.args.at(-1)!).hideWindow)).toEqual([false, true])
	})

	it('runs the backend and the frontend beside the stack', () => {
		const specs = createSharedSpecs({
			env: {},
			paths,
			ports: portsForOffset(0),
		})
		expect(specs.map((spec) => spec.label)).toEqual(['backend', 'app-frontend', 'codegen'])
	})
})

describe('dev runner tab URL', () => {
	it("names the tab after the App's account", () => {
		expect(appTabUrl('alice', 1420)).toBe('http://alice.localhost:1420/')
		// A host name cannot hold an underscore.
		expect(new URL(appTabUrl('big_bob', 1420)).hostname).toBe('big-bob.localhost')
	})
})
