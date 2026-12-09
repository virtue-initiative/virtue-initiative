#!/usr/bin/env bash
set -euo pipefail

CLIENT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$CLIENT_ROOT"

source "${CLIENT_ROOT}/scripts/version.sh"

BASE_VERSION="$(virtue_base_version)"
BUILD_LABEL="$(virtue_build_label)"
RELEASE_TAG="$(virtue_release_tag)"
ARCH="$(dpkg --print-architecture)"

INSTANCE=""
TYPE="release"
TYPEARG="--release"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --instance)
            INSTANCE="$2"
            shift 2
            ;;
        --debug)
            TYPE="debug"
            TYPEARG=""
            shift
            ;;
        *)
            echo "Unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

PKG_NAME="${INSTANCE:+virtue-$INSTANCE}"
PKG_NAME="${PKG_NAME:-virtue}"
BIN_NAME="$PKG_NAME"

# Third party notices for the Rust crates (CLIENT-037), made first so a crate
# with a license that isn't allowed fails the build before the long compile.
# build-deb-docker.sh makes them on the host, which has cargo-about and bun,
# and passes the file in.
NOTICES_FILE="${VIRTUE_NOTICES_FILE:-}"
if [[ -z "$NOTICES_FILE" ]]; then
    bun "$CLIENT_ROOT/../scripts/notices.ts" linux
    NOTICES_FILE="target-notices/linux/THIRD_PARTY_NOTICES.txt"
fi
if [[ ! -s "$NOTICES_FILE" ]]; then
    echo "ERROR: notices file $NOTICES_FILE is missing or empty" >&2
    exit 1
fi

VIRTUE_BUILD_LABEL="$BUILD_LABEL" VIRTUE_INSTANCE="$INSTANCE" cargo build $TYPEARG -p virtue-linux


PKG_DIR="target/debian/${PKG_NAME}_${BUILD_LABEL}_${ARCH}"
OUT_DEB="target/debian/${PKG_NAME}-linux_${BUILD_LABEL}_${ARCH}.deb"

rm -rf "target/debian"
mkdir -p "$PKG_DIR/DEBIAN"
mkdir -p "$PKG_DIR/usr/bin"
mkdir -p "$PKG_DIR/usr/lib/systemd/user"
mkdir -p "$PKG_DIR/usr/share/doc/$PKG_NAME"

install -m 0755 "target/$TYPE/virtue" "$PKG_DIR/usr/bin/$BIN_NAME"
install -m 0644 linux/README.md "$PKG_DIR/usr/share/doc/$PKG_NAME/README.md"

if [[ -n "$INSTANCE" ]]; then
    sed "s|exec /usr/bin/virtue daemon|exec /usr/bin/$BIN_NAME daemon|g" \
        linux/packaging/systemd/virtue.service \
        > "$PKG_DIR/usr/lib/systemd/user/${BIN_NAME}.service"
else
    install -m 0644 linux/packaging/systemd/virtue.service \
        "$PKG_DIR/usr/lib/systemd/user/virtue.service"
    install -m 0755 linux/packaging/debian/postinst "$PKG_DIR/DEBIAN/postinst"
    install -m 0755 linux/packaging/debian/prerm "$PKG_DIR/DEBIAN/prerm"

    mkdir -p "$PKG_DIR/usr/lib/systemd/system"
    install -m 0644 linux/packaging/systemd/virtue-update.service \
        "$PKG_DIR/usr/lib/systemd/system/virtue-update.service"
    install -m 0644 linux/packaging/systemd/virtue-update.timer \
        "$PKG_DIR/usr/lib/systemd/system/virtue-update.timer"

    mkdir -p "$PKG_DIR/usr/lib/$PKG_NAME"
    install -m 0755 linux/packaging/scripts/virtue-update-check.sh \
        "$PKG_DIR/usr/lib/$PKG_NAME/update-check.sh"
    printf '%s\n' "$RELEASE_TAG" > "$PKG_DIR/usr/lib/$PKG_NAME/release-tag"
    printf '%s\n' "$BUILD_LABEL" > "$PKG_DIR/usr/lib/$PKG_NAME/build-label"

    # Auto-update defaults to OFF so a locally-built package (a dev's own
    # native/Docker build, or a PR's --debug CI build) never installs a
    # timer that could overwrite it with whatever's on GitHub Releases.
    # Only the CI job that actually publishes a release build sets this.
    AUTO_UPDATE_ENABLED="0"
    if [[ "${VIRTUE_ENABLE_AUTO_UPDATE:-}" == "1" ]]; then
        AUTO_UPDATE_ENABLED="1"
    fi
    printf '%s\n' "$AUTO_UPDATE_ENABLED" > "$PKG_DIR/usr/lib/$PKG_NAME/auto-update-enabled"
fi

# Bundle libtesseract/liblept/libjpeg into the package instead of depending on
# the OS-provided packages. Leptonica's shared-library package was renamed
# from liblept5 to libleptonica6 (SONAME bump) starting with Debian trixie /
# newer Ubuntu releases, so a .deb built against one naming fails to install
# on the other. libjpeg is worse: Debian dropped the libjpeg v8 ABI
# (SONAME libjpeg.so.8, package libjpeg8/libjpeg-turbo8) entirely in favor of
# the v6b-compatible libjpeg62-turbo (SONAME libjpeg.so.62) -- on a build
# machine that links leptonica against the v8 ABI (e.g. Ubuntu), there is no
# installable libjpeg8 package on Debian at all, not just a rename. Vendoring
# all three avoids depending on any of these OS package names.
# libjpeg is a NEEDED entry of liblept.so.5, not of the binary itself, so this
# has to walk the full transitive closure (ldd) rather than just the direct
# NEEDED list (readelf -d) of the top-level binary.
BUNDLE_SONAMES="$(ldd "$PKG_DIR/usr/bin/$BIN_NAME" | grep -oE 'lib(tesseract|lept|leptonica|jpeg)[^ ]*\.so\.[0-9]+' | sort -u)"

mkdir -p "$PKG_DIR/usr/lib/$PKG_NAME"
BUNDLED_FILES=()
for soname in $BUNDLE_SONAMES; do
    resolved="$(ldd "$PKG_DIR/usr/bin/$BIN_NAME" | awk -v s="$soname" '$1==s {print $3}')"
    install -m 0644 "$resolved" "$PKG_DIR/usr/lib/$PKG_NAME/$soname"
    BUNDLED_FILES+=("$resolved")
done

# RPATH lets the dynamic linker find the bundled libs without needing them in
# the system ld cache. Each bundled .so also needs its own $ORIGIN RPATH
# because DT_RUNPATH does not propagate transitively to a library's own
# NEEDED entries (libtesseract.so.5 itself needs liblept.so.5).
patchelf --set-rpath "\$ORIGIN/../lib/$PKG_NAME" "$PKG_DIR/usr/bin/$BIN_NAME"
for soname in $BUNDLE_SONAMES; do
    patchelf --set-rpath '$ORIGIN' "$PKG_DIR/usr/lib/$PKG_NAME/$soname"
done

# Generate completion scripts from the installed binary itself, so an instance
# build completes its own binary name (CLIENT-036). These are the standard
# completion directories, so no setup is needed after installing the package.
mkdir -p "$PKG_DIR/usr/share/bash-completion/completions" \
    "$PKG_DIR/usr/share/zsh/vendor-completions" \
    "$PKG_DIR/usr/share/fish/vendor_completions.d"
"$PKG_DIR/usr/bin/$BIN_NAME" completions bash > "$PKG_DIR/usr/share/bash-completion/completions/$BIN_NAME"
"$PKG_DIR/usr/bin/$BIN_NAME" completions zsh > "$PKG_DIR/usr/share/zsh/vendor-completions/_$BIN_NAME"
"$PKG_DIR/usr/bin/$BIN_NAME" completions fish > "$PKG_DIR/usr/share/fish/vendor_completions.d/$BIN_NAME.fish"

# Bundle the eng.traineddata Tesseract language data file the same way the
# .so libs above are bundled, instead of depending on the OS tesseract-ocr-eng
# package (whose path/naming is distro-versioned, e.g.
# /usr/share/tesseract-ocr/5/tessdata vs 4.00/tessdata). We only need the
# file dropped by that package in the build image, not a runtime dependency
# on it. text-detection/src/linux.rs looks for a `tessdata` dir next to the
# installed binary and points Tesseract at it when found.
ENG_TRAINEDDATA="$(find /usr/share -name eng.traineddata 2>/dev/null | head -1)"
if [[ -z "$ENG_TRAINEDDATA" ]]; then
    echo "ERROR: eng.traineddata not found (is tesseract-ocr-eng installed in the build image?)" >&2
    exit 1
fi
mkdir -p "$PKG_DIR/usr/lib/$PKG_NAME/tessdata"
install -m 0644 "$ENG_TRAINEDDATA" "$PKG_DIR/usr/lib/$PKG_NAME/tessdata/eng.traineddata"
BUNDLED_FILES+=("$ENG_TRAINEDDATA")

# The Debian package that owns a file. With merged /usr, ldd may name a file by
# its /lib path while dpkg knows it by its /usr/lib path, or the reverse.
deb_package_of() {
    local real
    real="$(readlink -f "$1")"
    for candidate in "$1" "$real" "/usr${real#/usr}" "${real#/usr}"; do
        local pkg
        # "libjpeg62-turbo:amd64: /usr/lib/..." -> "libjpeg62-turbo:amd64"
        pkg="$(dpkg-query -S "$candidate" 2>/dev/null | head -1 | sed 's/: .*//')"
        if [[ -n "$pkg" ]]; then
            echo "$pkg"
            return 0
        fi
    done
    return 1
}

# Install the notices (CLIENT-022, CLIENT-037): the Rust crates' notices, then
# the copyright file of each Debian package whose files are bundled above,
# since the package doesn't depend on (or install) those packages.
NOTICES_OUT="$PKG_DIR/usr/share/doc/$PKG_NAME/THIRD_PARTY_NOTICES.txt"
cp "$NOTICES_FILE" "$NOTICES_OUT"
BUNDLED_PACKAGES=()
for file in "${BUNDLED_FILES[@]}"; do
    if ! pkg="$(deb_package_of "$file")"; then
        echo "ERROR: no Debian package owns bundled file $file, so its license is unknown" >&2
        exit 1
    fi
    BUNDLED_PACKAGES+=("$pkg")
done
{
    printf '\n%s\n' "$(printf '=%.0s' {1..80})"
    echo "Libraries bundled in the Linux package"
    echo
    echo "The package includes files from these Debian packages: Tesseract OCR, its"
    echo "English language data and the image libraries it uses. Each package's"
    echo "copyright file, with its licenses, follows."
    for pkg in $(printf '%s\n' "${BUNDLED_PACKAGES[@]}" | sort -u); do
        copyright="/usr/share/doc/${pkg%%:*}/copyright"
        if [[ ! -s "$copyright" ]]; then
            echo "ERROR: $copyright is missing, so $pkg's license can't be shipped" >&2
            exit 1
        fi
        echo
        printf '%s\n' "$(printf -- '-%.0s' {1..80})"
        echo "${pkg%%:*} $(dpkg-query -W -f='${Version}' "$pkg")"
        echo
        cat "$copyright"
    done
} >> "$NOTICES_OUT"
chmod 0644 "$NOTICES_OUT"

# Auto-detect remaining shared library dependencies via dpkg-shlibdeps, since
# the binary links libraries pulled in transitively by Cargo dependencies
# (leptess/tesseract-sys) that aren't tracked anywhere else. Run it across the
# main binary and the bundled libs together so leptonica/tesseract's own
# remaining sub-dependencies (libpng, libcurl, libtiff, ...) are still picked
# up, then strip out the bundled libs' own package entries since those are
# vendored, not system deps.
rm -rf debian
mkdir -p debian
cat > debian/control <<CONTROL
Source: $PKG_NAME
Section: utils
Priority: optional
Maintainer: Virtue Initiative <support@virtue.app>

Package: $PKG_NAME
Architecture: $ARCH
Depends: \${shlibs:Depends}
Description: Virtue Linux monitoring client
CONTROL
SHLIBS_DEPENDS="$(dpkg-shlibdeps -O "$PKG_DIR/usr/bin/$BIN_NAME" "$PKG_DIR"/usr/lib/"$PKG_NAME"/*.so.* 2>/dev/null \
    | sed -n 's/^shlibs:Depends=//p' \
    | sed -E 's/(^|, ?)(lib(tesseract5|lept5|leptonica6|jpeg8|jpeg-turbo8))( \([^)]*\))?//g' \
    | sed -E 's/^, //; s/, ,/,/g; s/, $//')"
rm -rf debian

EXTRA_DEPENDS="systemd"
if [[ -z "$INSTANCE" ]]; then
    EXTRA_DEPENDS="$EXTRA_DEPENDS, curl, jq"
fi

cat > "$PKG_DIR/DEBIAN/control" <<CONTROL
Package: $PKG_NAME
Version: $BASE_VERSION
Section: utils
Priority: optional
Architecture: $ARCH
Maintainer: Virtue Initiative <support@virtue.app>
Depends: $EXTRA_DEPENDS, $SHLIBS_DEPENDS
Description: Virtue Linux monitoring client
 Virtue command line and background service for screenshot monitoring.
CONTROL

dpkg-deb --root-owner-group --build "$PKG_DIR" "$OUT_DEB"
echo "Built $OUT_DEB"
