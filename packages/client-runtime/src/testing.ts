import type { Fetch } from './contract.ts'

export interface Sent {
	url: string
	method: string
	headers: Record<string, string>
	body?: unknown
}

/** A fetch that records each request and answers it with `answer`. */
export function recorder(answer: (request: Sent) => Response | Promise<Response>) {
	const sent: Sent[] = []
	const fetch: Fetch = async (url, init) => {
		const request: Sent = {
			url,
			method: init.method ?? 'GET',
			headers: { ...(init.headers as Record<string, string>) },
			...(init.body == null
				? {}
				: { body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body }),
		}
		sent.push(request)
		return answer(request)
	}
	return { sent, fetch }
}
