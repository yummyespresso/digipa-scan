#!/bin/bash
# Kurzer Test im Emulator: App starten, Seite prüfen, Kamera und Teilen ausprobieren, Bildschirmfotos ablegen.
set -x
mkdir -p out
APK=android/app/build/outputs/apk/debug/app-debug.apk
adb install -r "$APK"
adb shell pm grant app.digipa.scan android.permission.CAMERA
adb logcat -c
adb shell am start -n app.digipa.scan/.MainActivity
sleep 25
adb exec-out screencap -p > out/1-start.png
PID=$(adb shell pidof app.digipa.scan | tr -d '\r')
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
node android/ci/cdp.mjs > out/ergebnis.json 2> out/cdp-fehler.txt
sleep 3
adb exec-out screencap -p > out/2-teilen.png
adb shell input keyevent 4
sleep 2
adb exec-out screencap -p > out/3-nach-zurueck.png
adb logcat -d -s chromium:V cr_Console:V AndroidRuntime:E > out/logcat.txt || true
true
