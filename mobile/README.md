# NAS Hotel Ops — Mobile (Capacitor)

Native Android/iOS wrapper for NAS Hotel Ops. See `/root/.claude/plans/snappy-painting-fern.md`
(or ask for a copy) for the full architecture rationale. Short version:

- `capacitor.config.ts` points the app at the **live production URL**
  (`hotel-ops-app-production.up.railway.app`), not bundled HTML. So any
  change to `shared-data.js` (floors, rooms, departments, task types),
  `server.js`, or `public/**` ships to every installed app instantly —
  no store review, no rebuild, no version bump.
- Only changes **inside this `mobile/` directory** (icons, splash,
  permissions, push-notification native config, minimum OS version, or
  this config file itself) require a new native build and a new store
  submission. That's exactly what `.github/workflows/mobile-release.yml`
  is scoped to (`paths: mobile/**`).

## Layout

- `capacitor.config.ts` — app id, app name, server URL, plugin config.
- `VERSION` — human-controlled marketing version (semver). Bump this by
  hand when you intend a user-visible version change; CI only reads it.
  The build number (`versionCode` / `CFBundleVersion`) is auto-derived
  from the GitHub Actions run number — never edit that by hand.
- `www/` — local fallback content only. `index.html` is a placeholder
  Capacitor requires for `webDir`; `offline.html` is shown if the live
  URL can't be reached (network error).
- `assets/` — source icon/splash art for `@capacitor/assets generate`,
  copied from the existing `public/icons/` and brand color `#0f1420`.
- `android/`, `ios/` — **not committed to this repo.** The sandbox that
  authored this scaffold has no npm registry egress, so these native
  projects couldn't be generated or verified here. Instead,
  `.github/workflows/mobile-release.yml` generates them fresh on every
  run (`npx cap add android` / `npx cap add ios`, idempotent — a no-op
  if they already exist) before building, on GitHub's own runners which
  do have full registry access. This is a standard, supported Capacitor
  pattern and avoids committing large generated trees that would drift
  from `capacitor.config.ts`. If native-only customizations are added
  later (custom Java/Swift code beyond what Capacitor plugins provide),
  commit `android/` and `ios/` at that point and drop the `cap add`
  step from CI in favor of `cap sync` only.

## One-time local setup (run this once real npm/registry access + Android
## Studio / Xcode are available — CI does this automatically otherwise)

```
cd mobile
npm install
npx cap add android
npx cap add ios      # only fully buildable on macOS/Xcode, but the
                      # project files themselves can be generated anywhere
npx capacitor-assets generate   # regenerate icons/splash from assets/
```

- `fastlane/Appfile`, `fastlane/Fastfile` — the CI build/sign/deploy
  lanes (`android deploy_internal`/`promote_to_production`,
  `ios build_release`/`deploy_testflight`/`submit_for_review`). Kept
  here, one level above `android/`/`ios/`, specifically so `cap add`
  regenerating those two directories never touches it. Every credential
  a lane needs comes from `ENV[...]`, set from GitHub secrets by the
  workflow — see the Secrets Inventory in the plan doc. **Blueprint
  status:** authored against the approved architecture without a real
  developer account or generated native project to test against (this
  sandbox has no npm registry access — see below); re-verify exact
  paths/options once real accounts and a real `cap add` output exist,
  using the plan's dry-run verification checklist.

## appId

`com.nashotelops.app` is a placeholder. It must be reserved in both
Google Play Console and Apple App Store Connect during Phase 0 (see the
plan doc) — **it cannot be changed after the app's first store release**,
so confirm/change it before the first real production build if needed.
It must also stay in sync with `fastlane/Appfile`'s `package_name` /
`app_identifier` if it's ever changed before that first release.

## Workflows that use this project

- `.github/workflows/tests.yml` — regression suite, every push.
- `.github/workflows/mobile-release.yml` — triggered only by `mobile/**`
  changes; builds, signs, and auto-deploys to Internal Testing /
  TestFlight Internal group. Supports a `dry_run` input for structural
  validation before real store accounts exist.
- `.github/workflows/promote-production.yml` — manual-only
  (`workflow_dispatch`), gated by the `production-release` GitHub
  Environment's required-reviewer approval. Promotes an already-uploaded
  build to the public Play Store / submits it for Apple App Review.
  Never bypasses Apple's or Google's own mandatory review.
