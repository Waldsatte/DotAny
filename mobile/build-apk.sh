#!/usr/bin/env bash
# Builds the Android app into one installable APK (arm64, signed with the debug key so it can be installed by hand).
# `tauri android build` links the Rust library into the Android project with a symbolic link, which Windows refuses
# without developer mode; this does the same steps with a copy instead: build the Rust library for the phone, copy it
# into jniLibs, then let Gradle package it with the Rust step skipped.
#   bash mobile/build-apk.sh            -> mobile/out/DotAny.apk
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

ndk_bin="$(cygpath -u "$NDK_HOME")/toolchains/llvm/prebuilt/windows-x86_64/bin"
android="$here/src-tauri/gen/android"
export CC_aarch64_linux_android="$(cygpath -w "$ndk_bin/aarch64-linux-android24-clang.cmd")"
export CXX_aarch64_linux_android="$(cygpath -w "$ndk_bin/aarch64-linux-android24-clang++.cmd")"
export AR_aarch64_linux_android="$(cygpath -w "$ndk_bin/llvm-ar.exe")"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
# what wry and tauri read to write their Kotlin glue into the Android project
export WRY_ANDROID_PACKAGE=com.dotany.app
export WRY_ANDROID_LIBRARY=dotany_mobile_lib
export WRY_ANDROID_KOTLIN_FILES_OUT_DIR="$(cygpath -w "$android/app/src/main/java/com/dotany/app/generated")"
export TAURI_ANDROID_PACKAGE_UNESCAPED=com.dotany.app
export TAURI_ANDROID_PROJECT_PATH="$(cygpath -w "$android")"

cargo build --manifest-path "$here/src-tauri/Cargo.toml" --target aarch64-linux-android --lib --release --features tauri/custom-protocol

lib="$(cygpath -u "${CARGO_TARGET_DIR:-$here/src-tauri/target}")/aarch64-linux-android/release/libdotany_mobile_lib.so"
mkdir -p "$android/app/src/main/jniLibs/arm64-v8a"
rm -f "$android/app/src/main/jniLibs/arm64-v8a/libdotany_mobile_lib.so"
cp "$lib" "$android/app/src/main/jniLibs/arm64-v8a/"

cd "$android"
./gradlew.bat assembleArm64Debug -x rustBuildArm64Debug --console=plain -q
apk="$(ls -t app/build/outputs/apk/arm64/debug/*.apk | head -1)"
mkdir -p "$here/out"
cp "$apk" "$here/out/DotAny.apk"
ls -la "$here/out/DotAny.apk"
