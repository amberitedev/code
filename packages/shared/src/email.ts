/** Why `email` is not an address an account can use, or null if it is. */
export const emailProblem = (email: string) =>
	email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : 'Invalid email address!'
