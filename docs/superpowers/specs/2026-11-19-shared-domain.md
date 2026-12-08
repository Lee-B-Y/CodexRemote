# CodexRemote shared domain

Goal: all registered Windows hosts use https://codex.hitlee.de5.net, with one unique Bridge token and one dedicated SSH reverse listener per host. Android nicknames remain local; token selects the Windows host.

Use the existing Nginx rather than a new gateway process. Render case-sensitive, anchored token maps for `Sec-WebSocket-Protocol: codex-mobile-v1, token.<base64url>` and `Authorization: Bearer <token>`. Target values are operator-controlled IPv4 loopback ports only. Unknown, missing or ambiguous credentials return401; there is no default Windows target. Each Bridge still checks its token and Origin. Files route using Bearer; upload OPTIONS may return static CORS preflight without forwarding. Public static updates and edge-health remain independent.

Require Bearer for per-device /health and /diagnostics; anonymous requests must not report Lee's Windows as another host. Update Android diagnostic fetches to send selected token, and adjust cloud verification to authenticate primary health. The overview's current primary-host loopback probes remain primary-host probes.

Keep current Lee token/user/18787 listener intact. Store a root-only host registry and generate a root-only Nginx map file. Back up, nginx -t, reload only Nginx; preserve previous configuration if activation fails. Register further hosts with unique token, public SSH key and free loopback port, restricted user/PermitListen; never reuse the existing private SSH key on another computer. Cloud creates registration response with assigned tunnel user/port and verified public SSH host key. No new public ports, certificates, CDN or DNS.

Windows tools generate credentials locally, export a private registration request, import cloud response and create hidden interactive tasks. Parameterize server ID and local/remote ports with backwards-compatible defaults. Preserve Desktop version lock, process identity checks and ledger. Do not reinstall existing Lee tasks or disturb Codex chats. New Windows connection details are awaited from user; use temporary isolated mock upstreams to validate routing and file/WS isolation regardless of that availability. Never execute commands in the active work chat.

Publish an incremental signed Android release only after meaningful tests, cloud activation and verification. Phone is currently unavailable via USB; report any unexecuted actual install separately.
