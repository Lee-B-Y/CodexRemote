# Shared-domain implementation plan

**Goal:** route the same domain to independent Windows hosts by token.
**Architecture:** anchored Nginx maps and per-host reverse SSH listeners; current Windows remains18787.
**Spec:** ../specs/2026-11-19-shared-domain.md

- [x] Cloud: tested registry/map render/transactional install and registration tools; prevent token/port collisions, ambiguous auth and arbitrary upstreams. Restricted SSH registration with rollback and verified host-key response. 24 unit checks passed.
- [x] Windows: backward-compatible serverId/localPort/remotePort settings, local credential request and response import; generic hidden tasks and portable deployment bundle, no private credentials. 14 tests, PowerShell5.1 parse/UTF8 execution and78-file ZIP audit passed; current tasks unchanged.
- [x] Android: Bearer-scoped health/diagnostics requests, token validation errors and independent update path; selected-host diagnostics tests passed, full mobile277 passed.
- [x] Integrate: independent review passed; bootstrapped existing token, backed up and activated Nginx; original WSS/list/history success;41 actual isolated Nginx checks passed.
- [x] Connection not available and user explicitly chose tools first: completed onboarding ZIP/docs; second real Windows was not registered or validated, phone not available byUSB.
- [x] Signed/published lee.6/1206; original signer, APK full download/hash and static discovery verified; primary/other cloud services healthy; local/cloud instructions and status updated.

No repository reset or commits of unrelated existing changes; current checkout is the deployed working tree. Preserve live submission ledgers and existing SSH tunnel. Public shared-server root restriction remains in force; only private Alibaba root operations authorized.
