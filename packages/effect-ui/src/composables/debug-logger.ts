function getCallerLocation(): string {
	try {
		const stack = new Error().stack
		if (!stack) return ''

		const lines = stack.split('\n')
		const callerLine = lines[3]
		if (!callerLine) return ''

		const match = callerLine.match(/(https?:\/\/.+?|file:\/\/.+?|\/.*?):(\d+):\d+/)
		const [, fullPath, line] = match ?? []
		if (!fullPath) return ''

		const fileName = fullPath.split('/').pop()?.split('?')[0] || fullPath
		return `${fileName}:${line}`
	} catch {
		return ''
	}
}

const noop = () => {}

/** `console.debug` with `[namespace] file:line` in front, and nothing in a production build. */
export function useDebugLogger(namespace: string): (...args: ReadonlyArray<unknown>) => void {
	if (import.meta.env.PROD) return noop

	return (...args) => {
		const location = getCallerLocation()
		const prefix = location ? `[${namespace}] ${location}` : `[${namespace}]`
		console.debug(prefix, ...args)
	}
}
