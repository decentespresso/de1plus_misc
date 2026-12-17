#!/bin/bash
# Builds decent-help.apk (the "Help" launcher icon + wallpaper setter) without Gradle.
#   ./build.sh [wallpaper.png]     wallpaper is resized/cropped to 1920x1200 and bundled
# Needs: Android SDK (build-tools 36, platform 36) and Android Studio's JDK.
# Signing key: help-release.jks + help-release.pass (keep both safe: updates need the same key).
set -euo pipefail
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
BT=$SDK/build-tools/36.0.0
JAR=$SDK/platforms/android-36/android.jar
JDK=${JAVA_HOME:-"/Applications/Android Studio.app/Contents/jbr/Contents/Home"}
export JAVA_HOME="$JDK" PATH="$JDK/bin:$PATH"
WP=${1:-wallpaper-source-ben-light.jpeg}
OUT=build; rm -rf $OUT; mkdir -p $OUT/classes $OUT/assets

# Wallpaper: exactly the tablet's 1920x1200 (centre crop, so 16:9 art fills 16:10).
python3 - "$WP" $OUT/assets/wallpaper.png <<'PY'
import sys
from PIL import Image, ImageOps
im = Image.open(sys.argv[1]).convert("RGB")
ImageOps.fit(im, (1920, 1200), Image.LANCZOS).save(sys.argv[2], optimize=True)
PY

if [ ! -f help-release.jks ]; then
  openssl rand -hex 16 > help-release.pass
  "$JDK/bin/keytool" -genkeypair -keystore help-release.jks -alias help -keyalg RSA -keysize 2048 \
    -validity 36500 -storepass "$(cat help-release.pass)" -dname "CN=Decent Espresso Help, O=Decent Espresso" >/dev/null
  echo "Created signing key help-release.jks (password in help-release.pass): save both somewhere safe."
fi

$BT/aapt2 compile --dir res -o $OUT/res.zip
$BT/aapt2 link -o $OUT/unsigned.apk -I $JAR --manifest AndroidManifest.xml -A $OUT/assets \
  --java $OUT/gen $OUT/res.zip
"$JDK/bin/javac" -source 11 -target 11 -nowarn -classpath $JAR -d $OUT/classes \
  $(find src $OUT/gen -name '*.java') 2>&1 | grep -v 'bootstrap classpath' || true
$BT/d8 --release --min-api 26 --lib $JAR --output $OUT $(find $OUT/classes -name '*.class')
(cd $OUT && zip -q -j unsigned.apk classes.dex)
$BT/zipalign -f -p 4 $OUT/unsigned.apk $OUT/aligned.apk
PATH="$JDK/bin:$PATH" $BT/apksigner sign --ks help-release.jks --ks-key-alias help \
  --ks-pass file:help-release.pass --out decent-help.apk $OUT/aligned.apk
echo "built $(pwd)/decent-help.apk ($(du -h decent-help.apk | cut -f1))"
