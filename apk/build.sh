#!/bin/bash
set -e
cd "$(dirname "$0")"

ANDROID_JAR=/usr/share/java/com.android.android-23.jar
DX_JAR=/usr/share/java/com.android.dx.jar
OUT=轻聊.apk
KS=release.keystore
PASS=qingliao123

echo "[1/7] 清理旧产物"
rm -rf build classes.dex compiled.zip flat "$OUT" app-unsigned.apk
mkdir -p build

echo "[2/7] aapt2 编译资源"
aapt2 compile --dir res -o compiled.zip

echo "[3/7] aapt2 链接生成 base.apk"
mkdir -p flat && unzip -qo compiled.zip -d flat
aapt2 link -o app-unsigned.apk \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  --min-sdk-version 21 \
  --target-sdk-version 28 \
  flat/*.flat

echo "[4/7] javac 编译 Java"
javac --release 8 -classpath "$ANDROID_JAR" -d build src/*.java

echo "[5/7] dx 转 dex"
java -cp "$DX_JAR" com.android.dx.command.Main --dex --output=classes.dex build

echo "[6/7] 打包 classes.dex 和离线页进 APK"
cp app-unsigned.apk tmp.apk
zip -q -j tmp.apk classes.dex
# Android 约定 assets 路径： APK 内需为 assets/offline.html
rm -rf assets_pkg && mkdir -p assets_pkg/assets
cp assets/offline.html assets_pkg/assets/offline.html
(cd assets_pkg && zip -q -r ../tmp.apk assets)
rm -rf assets_pkg
mv tmp.apk app-unsigned.apk

echo "[7/7] 生成密钥并签名"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -alias qingliao -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=QingLiao, OU=QingLiao, O=QingLiao, L=Beijing, ST=Beijing, C=CN" >/dev/null 2>&1
fi
jarsigner -keystore "$KS" -storepass "$PASS" -keypass "$PASS" \
  -signedjar "$OUT" app-unsigned.apk qingliao 2>&1 | grep -v Warning | grep -v "warning:" || true

echo ""
echo "✅ 打包完成：$OUT"
ls -la "$OUT"
