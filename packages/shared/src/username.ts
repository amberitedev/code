/** Why `username` cannot name an account, or null if it can. */
export const usernameProblem = (username: string) =>
	/^[a-zA-Z0-9._-]{1,39}$/.test(username)
		? null
		: 'Username must contain 1 to 39 letters, numbers, dots, underscores, or hyphens'
