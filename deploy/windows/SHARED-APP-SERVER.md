# Optional shared AppServer owner

This feature is **off by default**. Existing installations and default task installation keep the two Bridge/tunnel roles and stdio behavior. The added appserver role cannot run without explicit private ownership configuration. No migration is automatically executed.

Run Windows PowerShell as the same interactive user who runs Desktop. Prepare while Desktop is still running if desired:

```powershell
& .\deploy\windows\shared-app-server.ps1 -Prepare
```

The result prints a new private plan directory containing exact settings/task backups, the unchanged User and process environment snapshots, and migration notes. It never changes settings, tasks, processes, registration, User/System environment or ledgers. Keep the directory private; its settings backup contains the pairing token. Review its README and the public scripts before continuing.

For Desktop builds where the legacy IPC router is unavailable, generate a **new** plan with `-Prepare -DirectControl`. This mode submits through the dedicated shared App Server after verifying the requested thread is loaded there. Open an existing chat in the shared Desktop before sending from the phone. Legacy IPC handoff, mobile automatic queue delivery, and mobile side chat creation are unavailable in this mode. Wait for any Desktop work to finish before closing it to activate. Verify ordinary send and a Desktop tool in a dedicated test chat after activation.

To keep the original ChatGPT icon, prepare with `-Prepare -DirectControl -OrdinaryLaunch`. After the owner and Bridge have started, activation sets `CODEX_APP_SERVER_WS_URL` at Windows User scope and notifies Explorer. The original icon can then be used to start Desktop. The first icon launch still needs verification on this machine. If Explorer retains its earlier environment, use `-Launch` for the current Windows sign-in and check the icon again after signing in next time. A conflicting `CODEX_APP_SERVER_FORCE_CLI=1` at User or Machine scope prevents this option.

Close Desktop yourself. The future, explicit activation commands are:

```powershell
& .\deploy\windows\shared-app-server.ps1 -Activate -PlanDirectory '<printed-plan-directory>' -DryRun
& .\deploy\windows\shared-app-server.ps1 -Activate -PlanDirectory '<printed-plan-directory>'
```

Activation requires the original Windows user, Desktop fully closed, unchanged plan/settings, the current Appx CLI with `app-server --listen`, a free `127.0.0.1:8788`, and the verified Bridge task. It starts the App Server under an independent hidden login task and restarts the Bridge. An ordinary launch plan then sets the User environment and returns to let the user click the original icon. A process-only plan starts the executable named in the current Appx manifest with the same `CODEX_HOME` and `CODEX_APP_SERVER_WS_URL=ws://127.0.0.1:8788`. The Bridge and the shared server have separate task and process identities.

Plans prepared without `-OrdinaryLaunch` set the address for the launched Desktop process. For these plans, and as a fallback for ordinary launch, use:

```powershell
& .\deploy\windows\shared-app-server.ps1 -Launch -PlanDirectory '<printed-plan-directory>'
```

The launch command waits for the independently owned local App Server before starting Desktop. With `-OrdinaryLaunch`, allow the login task to start the App Server before opening the icon after sign-in.

The scheduled owner runs the current user's packaged CLI from a verified, versioned copy under `private/desktop-runtime/<Appx version>/app/resources`. Its code-mode host and bundled Windows helpers live alongside it. Removing the prior Store package during an update leaves the running owner's tools available. Each launch compares the local files to the current package using SHA-256. Never distribute the private runtime directory.

After a Desktop package update, `-Launch` checks the recorded runtime version and exact local path, process identity, loopback arguments, supervisor, launcher and task. Legacy owners can still use the current or activation Appx CLI. Maintenance checks for a new runtime at login and every ten minutes. It waits for Desktop exit and idle sessions before switching the owner. This also migrates an existing owner that still runs from WindowsApps. The original ChatGPT icon continues to work.

The isolated dual-client probe is not production acceptance. External AppServer mode can alter Desktop-specific tools and runtime environment. After authorized activation, verify real model operation, approvals, history and Desktop tools separately. A launched process or listening port does not establish that parity.

The documented native OS worker for `userVerification/enroll`, `userVerification/delete` and `userVerification/verify` is available only with local stdio/in-process transport. A WebSocket peer needs a device authenticator. This less common API restriction is separate from ordinary model requests; this tool does not establish that Desktop supports those verification flows over an external WebSocket.

To revert, close Desktop yourself, then run:

```powershell
& .\deploy\windows\shared-app-server.ps1 -Rollback -PlanDirectory '<printed-plan-directory>' -DryRun
& .\deploy\windows\shared-app-server.ps1 -Rollback -PlanDirectory '<printed-plan-directory>'
```

Before changing live settings, activation saves the exact target bytes in `settings.activated.json` and its hash in `activation.json`. Recovery accepts only the exact before or after settings hash and recorded phases. An interrupted activation may resume through `-Activate` with the original plan, or use `-Rollback`; dry-run both first. If rollback restored settings but a later Bridge/Desktop step failed, rerun the same rollback to finish those steps. A completed rollback returns without repeating changes; use a new Prepare plan for another activation.

Rollback checks settings and task/process identity, restores the User environment value for an ordinary-launch plan, stops the dedicated App Server, restores the settings backup, and restarts Bridge and Desktop. It preserves the live submission and prompt queue ledgers. If settings, a managed environment value, or process identity changed outside the migration, inspect the current state before retrying. Keep `activation.json` for resuming a partial operation.
