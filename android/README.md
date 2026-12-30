# Intacsep reader (Android)

One-button APK: install, grant permissions, tap **Iniciar**, lock the phone.

The APK posts phone GPS and nearby HoneyComm advertisements to
`POST /ble-scanner/:scannerKey` with the shared Bearer token from
`secrets.properties` (gitignored). Copy `secrets.properties.example` and fill
the same key/token as `server/.env.ble-scanner`.

Build:

```bash
cd android
./gradlew assembleDebug
```

The debug APK is `app/build/outputs/apk/debug/app-debug.apk`.
