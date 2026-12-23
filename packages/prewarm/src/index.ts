// prewarm builds a Cargo workspace's programs once per distinct set of inputs and shares them
// between checkouts: from a cache, from CI, or by compiling in a build output that starts as a
// copy of another checkout's. It also runs Cargo's tests and Clippy in that build output.

export { checkCrates, clippyCrates, testCrates } from './commands.ts'
export { importedPackages, submodules } from './crates.ts'
export {
	ensureProgram,
	fetchPrograms,
	type ProgramBuild,
	programKey,
	inputContents,
	programsArtifact,
	programsBuild,
} from './programs.ts'
export { recordTiming } from './timings.ts'
export { engineEnvFile, processIsRunning, programFile, readSharedEnv } from './util.ts'
