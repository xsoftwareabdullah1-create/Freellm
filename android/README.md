# Freellm Android client

Native Android app written in Java and XML (no Kotlin).

## Build

The GitHub Actions workflow `.github/workflows/android.yml` builds a debug APK with JDK 17, Gradle 8.9 and Android SDK 35. The artifact is named `freellm-debug-apk`.

The current app can connect to a configured Freellm gateway and list available models. Chat UI, account sign-in, secure token storage, and API playground integration are future work.
