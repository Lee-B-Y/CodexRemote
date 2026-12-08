# Drafts and Side Chats Implementation Plan

**Goal:** durable per-device/per-thread unsent content, native attached side chats grouped under their main conversation and creatable on Android.
**Architecture:** independent IndexedDB draft store and controller; actual AppServer attachment + Desktop ownership for side chat, explicit summary metadata; root integrates request acknowledgments, App and UI. Existing WSS/SSH and static Android updates remain.
**Spec:** ../specs/2026-11-20-drafts-sidechats.md

- [x] Feasibility: generate current CLI schema; isolate empty paginated parent + attached fork; verify persistence after creator exit and Desktop ownership. Inspect native boundary/instructions and deep-link constraints.
- [x] Draft worker: durable revisions, real Blob restore, scoped keys, retention and pending/unknown delivery; draftStore/useDraft and Composer implemented. Hydration, quota failure, changing device/thread and delayed acknowledgment review findings have regression coverage.
- [x] Server worker: explicit metadata/discovery, durable attached-fork identity, exact role/boundary evidence and Desktop handoff implemented. Real Desktop-owned parent exposed the separate-process writer restriction; default stdio creation remains disabled instead of claiming unsupported operation.
- [x] Navigation worker: Desktop projects/recent, main side menu, actual child selection, orphans and Guardian filtering implemented.
- [x] Root integration: host acknowledgments, revision-safe draft clearing, lifecycle/retention, creation identity and uncertain delivery guards wired end to end.
- [x] Android verification and publication: 329 mobile tests and 50 real-browser checks pass; signed lee.7/1207 published, full public APK hash verified. S25 remains unavailable, physical Android acceptance pending.
- [x] Production read-only verification: public authentication, list/history, real attached discovery and cloud overview pass; only Bridge maintained, live submission ledger unchanged.
- [x] Shared-owner feasibility: official Desktop CODEX_APP_SERVER_WS_URL and current bundled CLI verified in isolation. Production AppServerBridge API creates one attached child with exact role/boundary; disconnect/reconnect returns the same child while the parent remains readable. No model turn issued.
- [x] Shared-owner recovery and Windows migration tools reviewed. 27 Windows tests pass; actual Prepare completed, actual Desktop-running Activate dry-run rejected with settings/tasks/environment unchanged. New 90-file kit audited; production stdio and live Desktop unchanged.
- [x] Final local/cloud documentation and state synchronized and read back. Public APK remains lee.7, shared mode explicitly prepared but not activated; kit checksum and 329/206/27/50 evidence recorded. Cloud documentation backup: /var/backups/codex-remote/drafts-sidechats-docs-20261120-183232-435710.
- [ ] User closes Desktop and explicitly activates shared owner; verify actual Desktop history, model, approvals/tools and phone creation afterward. Isolated dual-client proof does not substitute for this acceptance.

Source remains in deployed dirty working checkout; do not reset unrelated changes or commit all. No new worktree needed for runtime verification; workers have exclusive files and root coordinates shared contracts. Do not automatically create a new Codex user-owned task.
