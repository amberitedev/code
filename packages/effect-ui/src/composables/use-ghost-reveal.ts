/**
 * Class for the container that replaces ghost placeholders, so it fades in once instead of
 * popping. Empty until ghosts were shown, which keeps cached content rendering with no fade.
 *
 * The caller keeps `hadGhosts` in its Model, set once its ghosts show, and binds the class on the
 * element that mounts when the ghosts go away: `.class(useGhostReveal(model.hadGhosts))`.
 */
export const useGhostReveal = (hadGhosts: boolean) =>
	hadGhosts
		? 'transition-opacity duration-150 motion-reduce:transition-none [@starting-style]:opacity-0'
		: ''
