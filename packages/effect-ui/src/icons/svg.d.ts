// `*.svg?view` modules, as the `svgViews` Vite plugin writes them. A program that imports the
// plugin (a Vite config) gets this declaration through its reference.
declare module '*.svg?view' {
	const icon: import('./Icon.ts').Icon
	export default icon
}
