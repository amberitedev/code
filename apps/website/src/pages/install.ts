// `curl -fsSL <site>/install | sh`: the Core's install script, served as a file so it costs no
// request. `public/_headers` gives it a text content type.
import script from '../../../core/scripts/install.sh?raw'

export const GET = () => new Response(script)
