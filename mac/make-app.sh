#!/bin/bash
# Build the app in release mode and assemble it in a staging dir (no Xcode needed).
#   ./make-app.sh             build and ad-hoc sign .build/app.noindex/$APP_NAME.app
#   ./make-app.sh --install   also move it to ~/Applications/$APP_NAME.app and register it with LaunchServices
# The staging dir is hidden and ends in .noindex, so Spotlight never lists a second copy.
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME=Archipelago   # the one place the app is named (Swift reads it back from CFBundleName)
BUNDLE_ID="ch.taebersold.$(echo "$APP_NAME" | tr '[:upper:]' '[:lower:]')"
# Executable target in Package.swift (currently the same as APP_NAME).
PRODUCT="$(sed -n 's/.*executableTarget(name: "\([^"]*\)".*/\1/p' Package.swift)"

INSTALL=0
for a in "$@"; do
    case "$a" in
        --install) INSTALL=1 ;;
        *) echo "unknown flag: $a" >&2; exit 2 ;;
    esac
done

swift build -c release --product "$PRODUCT"
BIN="$(swift build -c release --show-bin-path)/$PRODUCT"

# Rebuild the icon when its renderer is newer than the .icns.
ICNS="Design/$APP_NAME.icns"
if [[ ! -f "$ICNS" || Design/make_icon.swift -nt "$ICNS" ]]; then Design/make-icns.sh "$APP_NAME"; fi

LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
# Older builds assembled the app in build/, where Spotlight indexed it as a second copy.
if [[ -d "build/$APP_NAME.app" ]]; then
    "$LSREGISTER" -u "$PWD/build/$APP_NAME.app" 2>/dev/null || true
    rm -rf "build/$APP_NAME.app"
fi

STAGE=.build/app.noindex
APP="$STAGE/$APP_NAME.app"
mkdir -p "$STAGE"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/$APP_NAME"
cp "$ICNS" "$APP/Contents/Resources/$APP_NAME.icns"
cp Samples/example.apg "$APP/Contents/Resources/example.apg"
cp -R Samples/figures "$APP/Contents/Resources/figures"
# The common core (shared with the Obsidian plugin), run by JavaScriptCore.
mkdir -p "$APP/Contents/Resources/core"
cp ../src/core.js ../src/richtext.js ../src/latex.js ../src/fromlatex.js "$APP/Contents/Resources/core/"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>$APP_NAME</string>
    <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
    <key>CFBundleName</key><string>$APP_NAME</string>
    <key>CFBundleDisplayName</key><string>$APP_NAME</string>
    <key>CFBundleIconFile</key><string>$APP_NAME</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>0.1</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
    <key>LSMinimumSystemVersion</key><string>15.0</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>NSPrincipalClass</key><string>NSApplication</string>
    <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
    <key>CFBundleDocumentTypes</key>
    <array><dict>
        <key>CFBundleTypeName</key><string>$APP_NAME document</string>
        <key>CFBundleTypeRole</key><string>Editor</string>
        <!-- Only .apg: plain .md files keep whatever app they had and open here only via Cmd+O. -->
        <key>LSHandlerRank</key><string>Owner</string>
        <key>LSItemContentTypes</key>
        <array><string>$BUNDLE_ID.doc</string></array>
    </dict></array>
    <key>UTImportedTypeDeclarations</key>
    <array><dict>
        <key>UTTypeIdentifier</key><string>net.daringfireball.markdown</string>
        <key>UTTypeDescription</key><string>Markdown document</string>
        <key>UTTypeConformsTo</key><array><string>public.plain-text</string></array>
        <key>UTTypeTagSpecification</key>
        <dict><key>public.filename-extension</key><array><string>md</string><string>markdown</string></array></dict>
    </dict></array>
    <key>UTExportedTypeDeclarations</key>
    <array><dict>
        <!-- A .apg file is Markdown inside, so Quick Look and text editors can still read it. -->
        <key>UTTypeIdentifier</key><string>$BUNDLE_ID.doc</string>
        <key>UTTypeDescription</key><string>$APP_NAME document</string>
        <key>UTTypeConformsTo</key><array><string>net.daringfireball.markdown</string><string>public.plain-text</string></array>
        <key>UTTypeTagSpecification</key>
        <dict><key>public.filename-extension</key><array><string>apg</string></array></dict>
    </dict><dict>
        <key>UTTypeIdentifier</key><string>$BUNDLE_ID.template</string>
        <key>UTTypeDescription</key><string>$APP_NAME map template</string>
        <key>UTTypeConformsTo</key><array><string>public.data</string></array>
    </dict></array>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null

codesign -s - --force --deep "$APP"
# Keep the staged copy out of LaunchServices, so Open With and the Dock resolve to the installed one.
"$LSREGISTER" -u "$PWD/$APP" 2>/dev/null || true
echo "Built $APP"

if (( INSTALL )); then
    DIR="$HOME/Applications"
    DEST="$DIR/$APP_NAME.app"
    mkdir -p "$DIR"
    pkill -x "$APP_NAME" 2>/dev/null && sleep 1 || true   # quit a running copy first
    # A stale copy in /Applications (from older installs) would show up twice in Spotlight.
    OLD="/Applications/$APP_NAME.app"
    if [[ -d "$OLD" && -w /Applications ]]; then
        "$LSREGISTER" -u "$OLD" 2>/dev/null || true
        rm -rf "$OLD"
        echo "Removed stale $OLD"
    fi
    rm -rf "$DEST"
    mv "$APP" "$DEST"
    "$LSREGISTER" -f "$DEST"
    touch "$DEST"
    echo "Installed $DEST"
fi
