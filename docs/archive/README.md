# 历史文档与遗留集成归档

本目录统一收纳 Phone Life 演进过程中的历史方向、阶段基线、早期调研、历史变更记录及遗留 DSH 集成文档。**此处内容仅供回溯历史设计决策，不代表当前 `0.8.0` 独立应用的现行实现**；现行文档请统一查阅 [文档中心](../README.md)。

## 一、历史方向、需求与演进方案

| 文档 | 阶段 / 说明 |
| --- | --- |
| [companion-direction.md](companion-direction.md) | `0.1.9` DSH 插件阶段的私人伙伴体验方向调整 |
| [reference-companion-analysis.md](reference-companion-analysis.md) | `0.1.x` 阶段对上游 `ai-companion-kit` / `qq-bridge` 的参考实现调研 |
| [companion-requirements.md](companion-requirements.md) | `0.3.0` 阶段确立的持续生活成品要求基线 |
| [free-life-maturity-plan.md](free-life-maturity-plan.md) | 2026-10-25 自由生活成熟度方案与第一阶段实施记录（链接已校对至现行源码） |

## 二、已过时的早期技术调研

| 文档 | 阶段 / 说明 |
| --- | --- |
| [phone-voice-capabilities.md](phone-voice-capabilities.md) | 2026-10-15（Round 63）Android 听说能力与 `phone-mcp` 核实，已被 `0.9.0` 桥接与连续内录实现替代 |

## 三、遗留 DSH 集成目录（`integrations/`）

| 文档 | 说明 |
| --- | --- |
| [integrations/deepseek-harness/README.md](../../integrations/deepseek-harness/README.md) | `0.7.0` 时期 DeepSeek Harness 宿主插件归档说明（目录仅剩 4 个胶水文件，不可独立构建） |
| [integrations/wechat/README.md](../../integrations/wechat/README.md) | 面向 DSH 宿主的严格微信 companion 替换包主文档（`0.8.0` 独立版不再消费） |
| [integrations/wechat/companion/PHONE-LIFE.md](../../integrations/wechat/companion/PHONE-LIFE.md) | `build-companion.py` 打包副本（与 `integrations/wechat/README.md` 同步） |
| [integrations/wechat/companion/README.md](../../integrations/wechat/companion/README.md) | 上游 `dsh-wechat@0.9.6` 原始发布 README（保留上游 MIT 合规文件） |

## 四、历史版本变更提案与设计记录（`0.1.x–0.6.0`）

原 `docs/changes/phone-life/` 下的 35 份历史变更记录统一归档于 `docs/archive/changes/phone-life/`（摘要已汇总至根目录 [CHANGELOG.md](../../CHANGELOG.md)）：

### 初始架构与早期基线（0.1.x – 0.4.x）

- [proposal.md](changes/phone-life/proposal.md) — Phone Life 初始提案
- [design.md](changes/phone-life/design.md) — 初始架构设计
- [spec-delta.md](changes/phone-life/spec-delta.md) — 初始规格增量
- [tasks.md](changes/phone-life/tasks.md) — `0.2.0` 集成任务与状态
- [usb-recovery.md](changes/phone-life/usb-recovery.md) — `0.2.2` Vivo USB 序列号丢失保护恢复
- [living-loop.md](changes/phone-life/living-loop.md) — `0.3.0` 持续生活循环、有界观察与可编辑记忆
- [observation-freshness.md](changes/phone-life/observation-freshness.md) — `0.3.1` 定时观察与行动后视觉反馈
- [autonomous-life.md](changes/phone-life/autonomous-life.md) — `0.4.0` 统一自主生活
- [observation-recovery.md](changes/phone-life/observation-recovery.md) — `0.4.1` 过期 Portal 前台恢复与 USB 诊断
- [model-response-contract.md](changes/phone-life/model-response-contract.md) — `0.4.2` 模型响应协议边界
- [verified-ime.md](changes/phone-life/verified-ime.md) — 受控普通编辑器 IME 输入模块

### 0.5.x 连续演进与自由生活模式

- [url-freshness.md](changes/phone-life/url-freshness.md) — `0.5.1` URL 派发新鲜度与已安装版本诊断
- [manual-wake.md](changes/phone-life/manual-wake.md) — `0.5.2` 显式人工唤醒
- [short-rest.md](changes/phone-life/short-rest.md) — `0.5.3` 短暂自然休息
- [portal-clipped-geometry.md](changes/phone-life/portal-clipped-geometry.md) — `0.5.4` 裁剪 Portal 标签不再触发失败 XML 回退
- [chat-action-relaxation.md](changes/phone-life/chat-action-relaxation.md) — `0.5.5` 主人授权后的聊天动作放宽
- [timeline-fixes-0.5.7.md](changes/phone-life/timeline-fixes-0.5.7.md) — `0.5.7` 时间线驱动的五项修复
- [input-focus-hint.md](changes/phone-life/input-focus-hint.md) — `0.5.10` 输入被拒时的白话焦点提示
- [never-self-pause.md](changes/phone-life/never-self-pause.md) — `0.5.11` 卡住不自我暂停，保持运行并询问主人
- [weekly-experience-review.md](changes/phone-life/weekly-experience-review.md) — `0.5.12` 每周经验复盘
- [shelving-not-ban.md](changes/phone-life/shelving-not-ban.md) — `0.5.13` 方法改为到期重开搁置而非永久封存
- [humanity-audit-0.5.14.md](changes/phone-life/humanity-audit-0.5.14.md) — `0.5.14` 人味审计：目标预算用完改搁下
- [waking-mind.md](changes/phone-life/waking-mind.md) — `0.5.15` 醒来念头
- [settings-redesign-0.5.16.md](changes/phone-life/settings-redesign-0.5.16.md) — `0.5.16` 设置页分组与开关重设计
- [canvas-send-human-route.md](changes/phone-life/canvas-send-human-route.md) — `0.5.17` 画布聊天发送改走“像人一样点发送”
- [canvas-retap-0.5.18.md](changes/phone-life/canvas-retap-0.5.18.md) — `0.5.18` 画布发送允许重读画面后再点一次
- [free-roam-0.5.19.md](changes/phone-life/free-roam-0.5.19.md) — `0.5.19` 自由生活模式（主人全权授权）
- [free-roam-shelf-0.5.20.md](changes/phone-life/free-roam-shelf-0.5.20.md) — `0.5.20` 自由模式绕过搁置与熔断
- [inspect-ocr-0.5.21.md](changes/phone-life/inspect-ocr-0.5.21.md) — `0.5.21` `inspect` 本地 OCR 坐标识别
- [free-input-0.5.22.md](changes/phone-life/free-input-0.5.22.md) — `0.5.22` 自由模式按画面判断输入焦点
- [continuous-memory-0.5.23.md](changes/phone-life/continuous-memory-0.5.23.md) — `0.5.23` 连续行动记忆、聊天唤回与逐渐淡化
- [free-send-0.5.24.md](changes/phone-life/free-send-0.5.24.md) — `0.5.24` 自由模式发送整条链路贯通

### 0.6.0 认知记忆交付

- [cognitive-memory-0.6.0.md](changes/phone-life/cognitive-memory-0.6.0.md) — `0.6.0` 认知记忆成品交付记录（现行文档见 [认知记忆](../cognitive-memory.md)）
