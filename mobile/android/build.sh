#!/usr/bin/env bash
# Android APK 构建（不依赖 Gradle）：aapt2 编译资源 → javac → d8 → 打包 → zipalign → apksigner
# 用法：ANDROID_SDK_ROOT=/path/to/sdk JAVA_HOME=/path/to/jdk ./mobile/android/build.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sdk="${ANDROID_SDK_ROOT:-/home/trae/toolchain/android-sdk}"
javaHome="${JAVA_HOME:-/home/trae/toolchain/jdk-17.0.11+9}"
buildTools="${sdk}/build-tools/34.0.0"
platformJar="${sdk}/platforms/android-34/android.jar"
out="${root}/build"

for tool in "${buildTools}/aapt2" "${buildTools}/d8" "${buildTools}/zipalign" "${buildTools}/apksigner" "${javaHome}/bin/javac"; do
  [ -x "${tool}" ] || { echo "缺少构建工具：${tool}"; exit 1; }
done
# d8/apksigner 是 java 启动脚本，必须能从 PATH 找到 java
export JAVA_HOME="${javaHome}"
export PATH="${javaHome}/bin:${PATH}"

rm -rf "${out}" "${root}/assets"
mkdir -p "${out}/gen" "${out}/classes" "${out}/dex" "${root}/assets/www"

# 唯一 UI 源在 src/mobile：构建期拷进 assets/www，避免出现第二份页面代码
cp -R "${root}/../../src/mobile/." "${root}/assets/www/"

echo "[1/6] aapt2 编译资源"
"${buildTools}/aapt2" compile --dir "${root}/res" -o "${out}/res.zip"

echo "[2/6] aapt2 链接（清单 + 资源 + assets）"
"${buildTools}/aapt2" link \
  -o "${out}/base.apk" \
  --manifest "${root}/AndroidManifest.xml" \
  -I "${platformJar}" \
  -A "${root}/assets" \
  --java "${out}/gen" \
  --auto-add-overlay \
  "${out}/res.zip"

echo "[3/6] javac 编译（android.jar 为引导类路径，Java 8 字节码交由 d8 脱糖）"
# core-lambda-stubs.jar 提供 LambdaMetafactory，让 lambda 通过编译后再由 d8 脱糖
"${javaHome}/bin/javac" -encoding UTF-8 -source 8 -target 8 -nowarn \
  -bootclasspath "${platformJar}" -classpath "${platformJar}:${buildTools}/core-lambda-stubs.jar" \
  -d "${out}/classes" \
  $(find "${root}/src" "${out}/gen" -name '*.java')

echo "[4/6] d8 生成 dex"
"${buildTools}/d8" --lib "${platformJar}" --min-api 24 --output "${out}/dex" \
  $(find "${out}/classes" -name '*.class')

echo "[5/6] 打包 classes.dex"
cp "${out}/base.apk" "${out}/unsigned.apk"
(cd "${out}/dex" && zip -q "${out}/unsigned.apk" classes.dex)

echo "[6/6] 对齐 + 签名"
# 正式发布需用户自有 keystore：SOLO_KEYSTORE / SOLO_KEYSTORE_PASS / SOLO_KEY_PASS / SOLO_KEY_ALIAS
# 未提供时退回本目录自动生成的 debug keystore（内部测试包，不可对外发布）
keystore="${SOLO_KEYSTORE:-${root}/debug.keystore}"
ksPass="${SOLO_KEYSTORE_PASS:-android}"
keyPass="${SOLO_KEY_PASS:-android}"
ksAlias="${SOLO_KEY_ALIAS:-androiddebugkey}"
if [ ! -f "${keystore}" ]; then
  "${javaHome}/bin/keytool" -genkeypair -keystore "${keystore}" -storepass "${ksPass}" -keypass "${keyPass}" \
    -alias "${ksAlias}" -dname "CN=Solo Mobile, O=SoloStudio" -keyalg RSA -keysize 2048 -validity 10000 > /dev/null 2>&1
  echo "[签名] 未提供正式 keystore：本次为 debug 签名，仅内部测试用（正式发布需用户自有 keystore）"
fi
"${buildTools}/zipalign" -f 4 "${out}/unsigned.apk" "${out}/aligned.apk"
"${buildTools}/apksigner" sign --ks "${keystore}" --ks-pass "pass:${ksPass}" --key-pass "pass:${keyPass}" \
  --ks-key-alias "${ksAlias}" \
  --out "${root}/SoloMobile.apk" "${out}/aligned.apk"
"${buildTools}/apksigner" verify --print-certs "${root}/SoloMobile.apk" | head -5

echo "APK 输出：${root}/SoloMobile.apk"
echo "签名提示：若上面证书为 CN=Solo Mobile（debug），该包仅供内部测试；正式签名需用户 keystore"
"${buildTools}/aapt2" dump badging "${root}/SoloMobile.apk" | head -8
