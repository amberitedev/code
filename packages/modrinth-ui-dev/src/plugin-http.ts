/** `@tauri-apps/plugin-http` for a tab: other sites are asked through the dev server, past CORS. */
export function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const request = new Request(input, init)
	return new URL(request.url).origin === window.location.origin
		? window.fetch(request)
		: window.fetch(`/__dev/other?url=${encodeURIComponent(request.url)}`, {
				method: request.method,
				signal: request.signal,
			})
}
