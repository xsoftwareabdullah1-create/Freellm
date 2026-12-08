# Freellm Android client

Native Android app written in Java and XML (no Kotlin).

## Features

- Configure a Freellm gateway URL and personal Freellm API key.
- Load the gateway's OpenAI-compatible model list.
- Select a model and send chat-completion requests.
- Display the model response in the app.

## Build

The GitHub Actions workflow `.github/workflows/android.yml` builds a debug APK with JDK 17, Gradle 8.9 and Android SDK 35. The artifact is named `freellm-debug-apk`.

## Requirements and limitations

The app needs a deployed Freellm Worker, an initialized D1 database, at least one enabled provider/model route, and a valid Freellm API key. It does not currently include account registration, secure local key storage, streaming, or conversation history.
