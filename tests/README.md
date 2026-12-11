# SpeakSharp E2E Testing Guide

This directory contains end-to-end (E2E) tests for the SpeakSharp application using Playwright.

## 🏁 Core Guideposts

### 1. Fail the assertion, not the regression sequence
Tests should surface failures immediately. If a selector isn't visible or a signal doesn't fire, the test should fail explicitly rather than hanging or retrying silently. The [nightly sequence](../tools/cloud-test/nightly/README.md) records ordinary failures per leg and continues; it stops only when the release or execution can no longer be verified or a safety stop applies.

### 2. Event-Based Waits (Deterministic Synchronization)
**Preference:** Always prefer event-based waits over static timeouts.

- **❌ BAD:** `await page.waitForTimeout(5000)` (Hard to tune, slow if too long, flaky if too short)
- **✅ GOOD:** `await page.waitForFunction(() => (window as unknown as { __e2eProfileLoaded__: boolean }).__e2eProfileLoaded__ === true)`

By injecting signals into the app (e.g., `__e2eProfileLoaded__`, `__e2eBridgeReady__`), we ensure that tests can wait for the observed contract instead of a fixed delay. A signal proves only its documented boundary: selectors are not readiness, sent events are not received proof, and missing/lost observations cannot be inferred.

### 3. Print Negatives, Assert Positives
- **Logging:** Record sanitized error codes, transitions and timings only. Do not copy transcript-bearing console text, audio or raw payloads into logs or shared artifacts.
- **Assertions:** Use `expect()` for success conditions. Avoid "Success ✅" console clutter.

## 🛠️ Infrastructure Layers

1.  **Network Layer (`mock-routes.ts`):** Intercepts Supabase/API calls.
2.  **Runtime Layer (`e2e-bridge.ts`):** Mocks browser APIs (SpeechRecognition) and injects initial state.
3.  **Orchestration Layer (`helpers.ts`):** Shared test utilities like `programmaticLoginWithRoutes`.

Refer to [product_release/ARCHITECTURE.md](../product_release/ARCHITECTURE.md) for the current architecture contract.
