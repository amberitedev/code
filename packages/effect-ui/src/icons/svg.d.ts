// `*.svg?view` modules, as the `svgViews` Vite plugin writes them. A program that imports them
// includes this file in its tsconfig.
declare module '*.svg?view' {
	const icon: import('./Icon.ts').Icon
	export default icon
}
