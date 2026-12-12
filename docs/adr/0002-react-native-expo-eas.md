# ADR-0002: React Native with Expo and EAS

- **Status:** Accepted
- **Date:** 2026-11-19
- **Scope:** wallory

## Context

Wallory is to run on iOS and Android. There is no Mac; development happens on Ubuntu.
The founder and the agent team work in TypeScript.

## Decision

We build Wallory with **React Native and Expo** (TypeScript, Expo Router).
iOS and Android builds as well as store uploads run via **EAS Build / EAS Submit**.
Native folders (`ios/`, `android/`) are not checked in but generated via prebuild.

## Alternatives

- **Flutter** – good performance, but Dart instead of TypeScript; no code sharing with web/backend.
- **Native (Swift + Kotlin)** – two codebases and impractical for iOS without a Mac.
- **PWA** – limited access to camera, file system and store presence.

## Consequences

- One codebase for both platforms, shared TypeScript with `home-core`.
- iOS builds depend on EAS (build quota, possibly costs). For testing on an iPhone:
  development build via EAS.
- Native modules only if Expo-compatible (config plugins); otherwise a new ADR.
