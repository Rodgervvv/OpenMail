#!/usr/bin/env bash
# Builds OpenMail.app from the Swift package and installs it in /Applications.
#
#   ./build-app.sh              # build + install
#   ./build-app.sh --no-install # build into .build/bundle only
#
# The bundle is ad-hoc signed so macOS will launch it locally. This is the
# development bundle; a Developer ID signature and notarization are needed
# before distributing it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo "==> compiling (release)"
swift build -c release

BIN=".build/release/OpenMailApp"
BUNDLE=".build/bundle/OpenMail.app"

echo "==> assembling bundle"
rm -rf "$BUNDLE"
mkdir -p "$BUNDLE/Contents/MacOS" "$BUNDLE/Contents/Resources"
cp "$BIN" "$BUNDLE/Contents/MacOS/OpenMail"
chmod +x "$BUNDLE/Contents/MacOS/OpenMail"

# SwiftPM stamps LC_BUILD_VERSION with the *deployment target* (15.0) instead
# of the SDK actually used, and AppKit keys the Liquid Glass appearance off
# that value — the app would otherwise render with the pre-Tahoe look
# (flat toolbar icons instead of the native glass capsules).
SDK_VERSION="$(xcrun --show-sdk-version 2>/dev/null || true)"
if [[ -n "$SDK_VERSION" ]] && command -v vtool >/dev/null; then
    vtool -set-build-version macos 15.0 "$SDK_VERSION" -replace \
        -output "$BUNDLE/Contents/MacOS/OpenMail.patched" \
        "$BUNDLE/Contents/MacOS/OpenMail" 2>/dev/null \
      && mv "$BUNDLE/Contents/MacOS/OpenMail.patched" "$BUNDLE/Contents/MacOS/OpenMail" \
      && echo "    linked-SDK stamp: $SDK_VERSION"
fi

cp Resources/AppIcon.icns "$BUNDLE/Contents/Resources/AppIcon.icns" 2>/dev/null || true

cat > "$BUNDLE/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>              <string>OpenMail</string>
    <key>CFBundleDisplayName</key>       <string>OpenMail</string>
    <key>CFBundleIdentifier</key>        <string>com.rodgervvv.openmail.native</string>
    <key>CFBundleExecutable</key>        <string>OpenMail</string>
    <key>CFBundleIconFile</key>          <string>AppIcon</string>
    <key>CFBundlePackageType</key>       <string>APPL</string>
    <key>CFBundleDevelopmentRegion</key> <string>en</string>
    <!-- AppKit localizes the standard menus (File, Edit, View, Window, Help)
         from the system's own translations only when the bundle declares a
         matching localization. The app's own strings are in Swift tables (see
         I18n), so these .lproj folders exist solely to let the system menus
         follow the macOS language. -->
    <key>CFBundleLocalizations</key>
    <array>
        <string>en</string>
        <string>zh-Hans</string>
    </array>
    <key>CFBundleShortVersionString</key><string>2.0.0</string>
    <key>CFBundleVersion</key>           <string>1</string>
    <key>LSMinimumSystemVersion</key>    <string>15.0</string>
    <key>NSHighResolutionCapable</key>   <true/>
    <key>NSPrincipalClass</key>          <string>NSApplication</string>
    <key>NSHumanReadableCopyright</key>  <string>MIT licensed. Derived from mail-samurai by Nicolás López.</string>
    <key>NSContactsUsageDescription</key><string>OpenMail uses your Contacts to autocomplete recipients.</string>
</dict>
</plist>
PLIST

# The declared localizations above need real folders on disk; without them
# AppKit sees an English-only bundle and leaves the system menus in English.
mkdir -p "$BUNDLE/Contents/Resources/en.lproj" "$BUNDLE/Contents/Resources/zh-Hans.lproj"
printf '"CFBundleDisplayName" = "OpenMail";\n' \
    > "$BUNDLE/Contents/Resources/en.lproj/InfoPlist.strings"
printf '"CFBundleDisplayName" = "OpenMail";\n' \
    > "$BUNDLE/Contents/Resources/zh-Hans.lproj/InfoPlist.strings"

# A stable signing identity matters: an ad-hoc signature changes with every
# rebuild, so macOS treats the new binary as a different app and the keychain
# prompts again on each launch. The Apple Development certificate is stable
# per machine, which is what a local build needs.
IDENTITY="${OPENMAIL_SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
    IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null \
        | grep -m1 "Apple Development" | sed 's/.*"\(.*\)"/\1/')"
fi

if [[ -n "$IDENTITY" ]]; then
    echo "==> signing as: $IDENTITY"
    codesign --force --deep --sign "$IDENTITY" --options runtime "$BUNDLE" 2>/dev/null \
      || codesign --force --deep --sign "$IDENTITY" "$BUNDLE" 2>/dev/null \
      || { echo "    signing failed, falling back to ad-hoc"; codesign --force --deep --sign - "$BUNDLE"; }
else
    echo "==> signing (ad-hoc; no Apple Development identity found)"
    codesign --force --deep --sign - "$BUNDLE"
fi
codesign --verify --deep --strict "$BUNDLE" && echo "    signature ok"

echo
echo "bundle: $BUNDLE"

if [[ "${1:-}" != "--no-install" ]]; then
    echo "==> installing to /Applications"
    if pgrep -f "/Applications/OpenMail.app/Contents/MacOS/OpenMail" >/dev/null 2>&1; then
        osascript -e 'tell application "OpenMail" to quit' >/dev/null 2>&1 || pkill -f "/Applications/OpenMail.app/Contents/MacOS/OpenMail" || true
        sleep 1
    fi
    rm -rf "/Applications/OpenMail.app"
    ditto "$BUNDLE" "/Applications/OpenMail.app"
    echo "    installed: /Applications/OpenMail.app"
fi
