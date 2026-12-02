# The Android toolchain for building this app. Set JAVA_HOME (JDK 17), ANDROID_HOME (with platform 35, build-tools 35
# and NDK 27) and NDK_HOME in your environment, or put those exports in env.local.sh beside this file (not committed).
[ -f "$(dirname "${BASH_SOURCE[0]}")/env.local.sh" ] && source "$(dirname "${BASH_SOURCE[0]}")/env.local.sh"
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17}"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
: "${NDK_HOME:?set NDK_HOME to an NDK inside the SDK}"
export JAVA_HOME ANDROID_HOME NDK_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$(cygpath -u "$JAVA_HOME" 2>/dev/null || echo "$JAVA_HOME")/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
