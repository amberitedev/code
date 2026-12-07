// The Vue originals twin tests import. Their props are not type-checked here.
declare module '*.vue' {
	import type { Component } from 'vue'

	const component: Component
	export default component
}
