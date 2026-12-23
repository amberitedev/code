interface ImportMetaEnv {
	readonly VITE_SITE?: string
}

/** The releases `vite.config.ts` read when the site was built. */
declare const __RELEASES__: import('./lib/releases.ts').Releases
