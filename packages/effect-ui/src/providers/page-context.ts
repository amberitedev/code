import { Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

export interface FloatingActionBarOffsets {
	readonly left: string
	readonly right: string
}

export interface PageContextFeatureFlags {
	readonly serverRamAsBytesAlwaysOn?: boolean
}

export interface PageContextValue {
	/** Pages may render sidebar content in `#sidebar-teleport-target` when true. */
	readonly hierarchicalSidebarAvailable: boolean
	readonly showAds?: boolean
	readonly adConsentAvailable?: boolean
	readonly floatingActionBarOffsets?: FloatingActionBarOffsets
	readonly featureFlags?: PageContextFeatureFlags
}

export const pageContextAtom = Atom.make<PageContextValue>({
	hierarchicalSidebarAvailable: false,
}).pipe(Atom.keepAlive)

/** Shared page layout context (`providePageContext` / `injectPageContext`). */
export const PageContext = UiAtom.share(pageContextAtom, { name: 'PageContext' })

/** Opens an external URL in the user's browser (`injectPageContext().openExternalUrl`). */
export class OpenExternalUrl extends Command.Service<OpenExternalUrl>()(
	'ui/page-context/OpenExternalUrl',
	{ args: { url: Schema.String } },
) {}
