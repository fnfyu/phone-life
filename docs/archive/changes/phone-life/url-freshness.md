# 0.5.1 — URL dispatch freshness and installed-version diagnosis

## Reproduction

The live 0.5.0 timeline contained repeated decisions about opening a Bing search, but no command acknowledgements/action attempts since 12:24. The installed runtime still compared raw fingerprints at its pre-dispatch boundary. The workspace's earlier semantic-page fix had not been installed; version labels alone did not distinguish those builds.

An isolated Runtime.tick fixture with a fixed browser/control and a changing capture fingerprint reproduced the exact displayed reason `画面已经变化，下一步重新看`, with zero URL dispatches. No physical phone actions or real model requests were used.

```powershell
$env:PHONE_LIFE_TEST_PACKAGE = '<USER_HOME>\.dsh\profiles\desktop\node_modules\dsh-phone-life'
.\node_modules\.bin\tsx.cmd --test tests\runtime-url-freshness.test.ts
```

The same test against the workspace proved another gap: even semantic changes to unrelated controls cancelled open_url, although opening the supplied URL does not depend on those controls.

## Change

- Retain the earlier semantic rather than raw capture-identity precheck.
- Exempt open_url from same-app page-control freshness, not from fresh observation, device binding, foreground switch rejection or Safety checks.
- Preserve page-control freshness for node/coordinate interactions.
- On a real discard, clear nextAction and record action-precheck-discarded with NOT_DISPATCHED, explicit acknowledgement/dispatch false and change flags; no raw UI, URL or audio is added to this event.
- Supply lastActionPrecheck to the next decision so it does not describe unexecuted proposals as failed phone operations.
- Bump host release to 0.5.1 to distinguish it from the installed old 0.5.0. Phone APK is unchanged.

## Validation

- Before: installed-source URL fixture failed with zero dispatches; workspace still failed changed-controls URL and stale-nextAction cases.
- After: 4 URL freshness cases plus 26 existing execution/recovery cases passed; TypeScript noEmit passed.
- These are deterministic isolated dispatch checks, not proof of live web navigation or overlay removal. A real DSH reload is required after installation; keep autonomous activity paused until the owner resumes it.

## Prevention

Building the workspace is not installation or runtime activation. Verify the profile package contents and live version separately; never infer that a running GUI has loaded a fix merely from a successful build.
