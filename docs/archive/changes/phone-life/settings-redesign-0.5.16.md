# 0.5.16 — settings page redesign: groups, switches, progressive disclosure

## Problems found (owner: "有点丑，可否重新设计" + "有没有要精简的")

1. One flat column: 22 capability checkboxes each with a full-paragraph manual page as its label; scrolling forever with no wayfinding.
2. Two identical save buttons (top of 你的伙伴 and bottom of 预算与资源) both calling `save`.
3. A decorative empty section "QQ 与微信" with a single sentence.
4. Raw JSON (`<pre>`) for device detection results and bridge status displayed inline.
5. Low-frequency configuration (standalone vision endpoint, ASR/voice Python paths, reference asset ID) occupying prime first-screen space.
6. Checkboxes with 20px hit areas labelled "risk-free" visually — install-alipay/system-settings/destructive toggles looked identical to benign ones.

## Design

- **Seven groups** with sticky anchor nav (伙伴设定 / 设备与桥接 / 自主行动 / 感知与声音 / 消息与社交 / 生活节律 / 模型与预算): related switches land together (notification scope moved next to notification awareness; quiet hours with message switches; rest cap renamed 生活节律).
- **Switch rows**: `Toggle()` helper (plain function returning DOM directly, so the existing no-expands-components test harness keeps working — 22 call sites converted mechanically) renders title (one sentence), help (small muted text), and an iOS-style 46×26 switch with `role="switch"`. Risky grants (installs, Alipay, system settings, destructive, cloud upload) get an amber border bar.
- **Progressive disclosure**: raw bridge JSON, device/app scan output, standalone vision endpoint, local ASR/voice paths → collapsed `<details>`; bridge status also gets a one-line human summary ("桥接服务在线/未连通 · reason") so the pre block is evidence, not the interface.
- **One sticky save bar** at bottom (保存常规配置 + 创建数据备份) replacing the duplicated buttons; the "QQ 与微信" filler section merged into 消息与社交 intro.
- Constraint kept: all colors via host CSS vars (`--background/--card/--border/--accent`) so the page follows DSH light/dark; every safety sentence preserved verbatim (默认关闭, 需 Android 授权, 单次审批边界, 不会自动点击同意); `confirmCapability`/`window.confirm` gates untouched.

## Tests

client-living-media-ui 13/13 and client-unified-ui pass unchanged (find-label semantics work because Toggle returns real `<label>` DOM; details-default-closed assertions still hold for advanced panels). Full suite 343/343, tsc clean.

## Deployment

Front-end bundle rebuilt via pack (no `--host-only` this time since client.tsx changed); APK unchanged; requires DSH restart.
