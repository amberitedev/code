# Third-party

## Bubblewrap

The Core for Linux carries an unchanged [Bubblewrap](https://github.com/containers/bubblewrap), a
program of its own that the Core starts, under the GNU Library General Public License, version 2 or
later. Every Core release has the source it was built from, with the licence inside, as
`bubblewrap-<version>.tar.xz`. `scripts/build-bubblewrap.sh` builds it, together with musl (MIT) and
libcap (BSD 3-Clause).
