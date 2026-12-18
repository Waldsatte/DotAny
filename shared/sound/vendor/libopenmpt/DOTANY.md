# libopenmpt 0.8.9 in DotAny Audio

- **Source**: https://lib.openmpt.org/files/libopenmpt/src/libopenmpt-0.8.9+release.makefile.tar.gz
  (SHA-256 `9273b88b67973cc69e54d748ab1b749399d6d07695f1c37d0c59f88b4106074f`), downloaded 2026-11-13.
- **License**: BSD-3-Clause (`LICENSE` in this directory), included in Audio's in-app License dialog by
  `audio/scripts/build.mjs`.
- **Kept unmodified**: `LICENSE`, `README.md`, `common/`, `soundlib/`, `sounddsp/`, `src/`, and core library files from
  `libopenmpt/` (headers, `libopenmpt_c.cpp`, `libopenmpt_cxx.cpp`, `libopenmpt_impl.cpp`, `libopenmpt_ext_impl.cpp`).
- **Omitted**: `include/` (`minimp3`, `stb_vorbis`, `miniz`, and other bundled third-party codecs), `contrib/`,
  `examples/`, `openmpt123/`, `test/`, `build/` (except `build/svn_version/svn_version.h`, included by
  `common/version.cpp`), `doc/`, and player plugins/bindings under `libopenmpt/`.
- **Build configuration**: Compiled once by `shared/sound/build.rs` (`build_openmpt`) for DotAny Audio and Hub's
  converter with C++17, `LIBOPENMPT_BUILD` (plus `UNICODE` on Windows), and no `MPT_WITH_*` flags — excluding zlib,
  MP3, Vorbis, Ogg, FLAC, Opus, and Media Foundation code (enforced by `audio/scripts/check-deps.mjs`).
- **Format gate**: Audio routes only MOD, XM, S3M, and IT files to libopenmpt (`formats.rs` and `module.rs`).
