// The Vue originals twin tests import. Their props are not type-checked here.
declare module '*.vue' {
	import type { Component } from 'vue'

	const component: Component
	export default component
}

// An icon as the old App drew it, for a twin test's Vue slot.
declare module '*.svg?component' {
	import type { Component } from 'vue'

	const component: Component
	export default component
}
