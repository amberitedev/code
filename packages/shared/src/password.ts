/** Why `password` is too short or too long, or null. The backend also scores its strength. */
export const passwordProblem = (password: string) =>
	password.length < 8
		? 'Password must be at least 8 characters'
		: password.length > 256
			? 'Password must be at most 256 characters'
			: null
