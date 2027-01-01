# Third-party

## Bubblewrap

The Core for Linux carries an unchanged [Bubblewrap](https://github.com/containers/bubblewrap), a
program of its own that the Core starts, under the GNU Library General Public License, version 2 or
later. Every Core release has the source it was built from, with the licence inside, as
`bubblewrap-<version>.tar.xz`. `scripts/build-bubblewrap.sh` builds it, together with musl (MIT,
[notice](https://git.musl-libc.org/cgit/musl/tree/COPYRIGHT)) and libcap (BSD 3-Clause,
[notice](https://git.kernel.org/pub/scm/libs/libcap/libcap.git/tree/License)).

## libseccomp

The Core for Linux has [libseccomp](https://github.com/seccomp/libseccomp) built in, unchanged, from
the package `libseccomp-dev` of Ubuntu 22.04, under the GNU Lesser General Public License, version 2.1.
Ubuntu has [its source](https://packages.ubuntu.com/source/jammy/libseccomp).
