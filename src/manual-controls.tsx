import React, { useEffect, useState } from 'react';
import { isAppAllowed, type Config } from './types.js';

export function useManualControls({
  active,
  config,
  mode,
  voiceInstalled,
  observation,
  screen,
  busy,
  run,
  execute,
  refresh,
}: {
  active: boolean;
  config: Config | null;
  mode: string | undefined;
  voiceInstalled: boolean;
  observation: any;
  screen: any;
  busy: boolean;
  run: (fn: () => Promise<any>) => Promise<any>;
  execute: (action: unknown, confirmed: boolean) => Promise<any>;
  refresh: () => Promise<void>;
}) {
  const [manualKind, setManualKind] = useState('key'),
    [key, setKey] = useState('back'),
    [nodeId, setNodeId] = useState(''),
    [manualText, setManualText] = useState(''),
    [launchPackage, setLaunchPackage] = useState(''),
    [coords, setCoords] = useState({ x: 0, y: 0, x2: 0, y2: 0, duration: 800 }),
    [gesturePath, setGesturePath] = useState(
      '[{"x":100,"y":100},{"x":260,"y":120},{"x":260,"y":300}]',
    ),
    [multiStrokesJson, setMultiStrokesJson] = useState(
      '[{"points":[{"x":220,"y":1200},{"x":420,"y":1200}],"startMs":0,"duration":500},{"points":[{"x":860,"y":1200}],"startMs":120,"duration":120}]',
    ),
    [pinchScale, setPinchScale] = useState(1.6),
    [rotateAngle, setRotateAngle] = useState(45),
    [tapCount, setTapCount] = useState(3),
    [swipeDir, setSwipeDir] = useState<'up' | 'down' | 'left' | 'right'>('up'),
    [systemActionName, setSystemActionName] = useState<
      | 'notifications'
      | 'quick_settings'
      | 'dismiss_notifications'
      | 'split_screen'
      | 'take_screenshot'
      | 'app_switch'
    >('notifications'),
    [orientationVal, setOrientationVal] = useState<
      'portrait' | 'landscape' | 'portrait_reverse' | 'landscape_reverse' | 'auto'
    >('auto'),
    [manualConsent, setManualConsent] = useState(false),
    [manualResult, setManualResult] = useState<any>(null);
  const [url, setUrl] = useState(''),
    [listenDuration, setListenDuration] = useState(8000);
  useEffect(() => {
    setManualConsent(false);
  }, [
    manualKind,
    coords,
    nodeId,
    manualText,
    key,
    launchPackage,
    gesturePath,
    multiStrokesJson,
    pinchScale,
    rotateAngle,
    tapCount,
    swipeDir,
    systemActionName,
    orientationVal,
    url,
    listenDuration,
    screen?.fingerprint,
    screen?.visualFingerprint,
    screen?.capturedAt,
  ]);
  useEffect(() => {
    setManualConsent(false);
    setManualResult(null);
    setNodeId('');
  }, [config?.serial, config?.adbPath, config?.pythonPath]);
  const nodes = (observation?.ui ?? []).filter((node: any) => !node.password);
  const manualTargetNode = nodes.find((node: any) => node.id === nodeId);
  const manualSendConfirmation =
    manualKind === 'tap-node' &&
    /发送|send/i.test(
      (manualTargetNode?.text ?? '') +
        ' ' +
        (manualTargetNode?.description ?? '') +
        ' ' +
        (manualTargetNode?.resourceId ?? ''),
    );
  const installerSurface = [
    'com.android.packageinstaller',
    'com.google.android.packageinstaller',
  ].includes(observation?.package);
  const paymentSurface = observation?.package === 'com.eg.android.AlipayGphone';
  const systemSettingsSurface = [
    'com.android.settings',
    'com.android.systemui',
    'com.android.permissioncontroller',
    'com.google.android.permissioncontroller',
  ].includes(observation?.package);
  const explicitlyEnabledSurface =
    (installerSurface && config?.allowAppInstalls) ||
    (paymentSurface &&
      config?.allowPurchases &&
      config &&
      isAppAllowed(observation.package, config)) ||
    (systemSettingsSurface && config?.allowSystemSettings);
  const manualAllowed =
    mode === 'takeover' &&
    !!observation?.connected &&
    Date.now() - Date.parse(observation.observedAt) <= config!.perception.maxObservationAgeMs &&
    Date.parse(observation.observedAt) <= Date.now() + 5000 &&
    (!observation.screen ||
      (observation.screen.current && Date.parse(observation.screen.expiresAt) > Date.now())) &&
    !observation.sensitive &&
    ((config && isAppAllowed(observation.package, config)) ||
      (installerSurface && config?.allowAppInstalls) ||
      (systemSettingsSurface && config?.allowSystemSettings) ||
      (observation.package === 'com.dsh.phonelife.voice' && config?.allowVoice)) &&
    !config?.denyApps?.includes(observation.package) &&
    (!config?.sensitiveApps?.includes(observation.package) || explicitlyEnabledSurface);
  const coordinateAction =
    manualKind === 'tap-coordinate' ||
    manualKind === 'double_tap' ||
    manualKind === 'multi_tap' ||
    manualKind === 'swipe' ||
    manualKind === 'drag_slider' ||
    manualKind === 'long_press';
  const routineKey =
    ['back', 'home'].includes(key) ||
    (config?.everydayActions &&
      (['recent', 'volume_up', 'volume_down', 'volume_mute'].includes(key) ||
        (['dpad_up', 'dpad_down', 'dpad_left', 'dpad_right'].includes(key) &&
          !observation?.ui?.some((n: any) => n.editable))));
  const requiresConfirmation =
    coordinateAction ||
    ['gesture', 'multi_gesture', 'pinch_zoom', 'two_finger_swipe', 'rotate_gesture', 'system_action', 'set_orientation', 'clipboard_set'].includes(manualKind) ||
    ['listen', 'speak', 'open_url'].includes(manualKind) ||
    manualSendConfirmation ||
    (manualKind === 'key' && !routineKey);
  const action =
    manualKind === 'speak'
      ? { kind: 'speak', text: manualText }
      : manualKind === 'listen'
        ? { kind: 'listen', duration: listenDuration }
        : manualKind === 'open_url'
          ? { kind: 'open_url', url }
          : manualKind === 'key'
            ? { kind: 'key', key }
            : manualKind === 'launch'
              ? { kind: 'launch', package: launchPackage }
              : manualKind === 'text'
                ? { kind: 'text', nodeId, text: manualText }
                : manualKind === 'clipboard_set'
                  ? { kind: 'clipboard_set', text: manualText }
                  : manualKind === 'system_action'
                    ? { kind: 'system_action', name: systemActionName }
                    : manualKind === 'set_orientation'
                      ? { kind: 'set_orientation', orientation: orientationVal }
                      : manualKind === 'tap-node'
                        ? { kind: 'tap', nodeId }
                        : manualKind === 'tap-coordinate'
                          ? { kind: 'tap', x: coords.x, y: coords.y }
                          : manualKind === 'double_tap'
                            ? { kind: 'double_tap', x: coords.x, y: coords.y }
                            : manualKind === 'multi_tap'
                              ? { kind: 'multi_tap', x: coords.x, y: coords.y, count: tapCount }
                              : manualKind === 'long_press'
                                ? { kind: 'long_press', x: coords.x, y: coords.y, duration: coords.duration }
                                : manualKind === 'drag_slider'
                                  ? {
                                      kind: 'drag_slider',
                                      fromX: coords.x,
                                      fromY: coords.y,
                                      toX: coords.x2,
                                      toY: coords.y2,
                                      duration: coords.duration,
                                    }
                                  : manualKind === 'pinch_zoom'
                                    ? { kind: 'pinch_zoom', scale: pinchScale, duration: coords.duration }
                                    : manualKind === 'two_finger_swipe'
                                      ? { kind: 'two_finger_swipe', direction: swipeDir, duration: coords.duration }
                                      : manualKind === 'rotate_gesture'
                                        ? { kind: 'rotate_gesture', angle: rotateAngle, duration: coords.duration }
                                        : manualKind === 'multi_gesture'
                                          ? {
                                              kind: 'multi_gesture',
                                              strokes: (() => {
                                                try {
                                                  return JSON.parse(multiStrokesJson);
                                                } catch {
                                                  return [];
                                                }
                                              })(),
                                            }
                                          : manualKind === 'gesture'
                                            ? {
                                                kind: 'gesture',
                                                points: (() => {
                                                  try {
                                                    return JSON.parse(gesturePath);
                                                  } catch {
                                                    return [];
                                                  }
                                                })(),
                                                duration: coords.duration,
                                              }
                                            : {
                                                kind: 'swipe',
                                                x1: coords.x,
                                                y1: coords.y,
                                                x2: coords.x2,
                                                y2: coords.y2,
                                                duration: coords.duration,
                                              };

  const coordField = (name: 'x' | 'y' | 'x2' | 'y2' | 'duration', label: string) => (
    <label key={name}>
      {label}
      <input
        type="number"
        min="0"
        value={coords[name]}
        onChange={(e) => setCoords({ ...coords, [name]: Number(e.target.value) })}
      />
    </label>
  );
  return config && active ? (
    <section>
      <h2>人工接管操作</h2>
      <p className="muted">
        接管后可以手动操作普通应用。白名单留空表示不限应用，禁止列表和权限开关照常有效。
      </p>
      {!manualAllowed && (
        <p className="help">先进入人工接管，再读取一次手机画面。</p>
      )}
      <div className="formgrid">
        <label>
          操作类型
          <select value={manualKind} onChange={(e) => setManualKind(e.target.value)}>
            <option value="key">导航按键</option>
            <option value="tap-node">点击已识别节点</option>
            <option value="text">输入节点文字</option>
            <option value="launch">打开应用</option>
            <option value="open_url">打开网址 / 应用商店链接</option>
            <option value="speak">通过手机朗读文字</option>
            <option value="listen">手机单次听写</option>
            <option value="tap-coordinate">坐标点击（单次确认）</option>
            <option value="double_tap">坐标双击（单次确认）</option>
            <option value="multi_tap">连续多击（单次确认）</option>
            <option value="swipe">坐标滑动（单次确认）</option>
            <option value="drag_slider">按住拖动 / 滑块（单次确认）</option>
            <option value="long_press">坐标长按（单次确认）</option>
            <option value="gesture">连续路径手势（单次确认）</option>
            <option value="pinch_zoom">双指缩放（单次确认）</option>
            <option value="two_finger_swipe">双指平行滑动（单次确认）</option>
            <option value="rotate_gesture">双指旋转（单次确认）</option>
            <option value="multi_gesture">多指并发手势（单次确认）</option>
            <option value="system_action">系统全局操作（单次确认）</option>
            <option value="set_orientation">屏幕方向（单次确认）</option>
            <option value="clipboard_set">写入剪贴板（单次确认）</option>
          </select>
        </label>
        {manualKind === 'multi_gesture' && (
          <label>
            多指轨道 JSON
            <input
              value={multiStrokesJson}
              onChange={(e) => setMultiStrokesJson(e.target.value)}
            />
            <small>1–5 指并发轨迹，每条含 points、startMs、duration。</small>
          </label>
        )}
        {manualKind === 'pinch_zoom' && (
          <>
            <label>
              缩放倍率（0.25–4.0）
              <input
                type="number"
                min={0.25}
                max={4}
                step={0.1}
                value={pinchScale}
                onChange={(e) => setPinchScale(Number(e.target.value))}
              />
            </label>
            {coordField('duration', '持续毫秒')}
          </>
        )}
        {manualKind === 'two_finger_swipe' && (
          <>
            <label>
              滑动方向
              <select
                value={swipeDir}
                onChange={(e) => setSwipeDir(e.target.value as 'up' | 'down' | 'left' | 'right')}
              >
                <option value="up">向上</option>
                <option value="down">向下</option>
                <option value="left">向左</option>
                <option value="right">向右</option>
              </select>
            </label>
            {coordField('duration', '持续毫秒')}
          </>
        )}
        {manualKind === 'rotate_gesture' && (
          <>
            <label>
              旋转角度（-180–180°）
              <input
                type="number"
                min={-180}
                max={180}
                step={15}
                value={rotateAngle}
                onChange={(e) => setRotateAngle(Number(e.target.value))}
              />
            </label>
            {coordField('duration', '持续毫秒')}
          </>
        )}
        {manualKind === 'system_action' && (
          <label>
            系统动作
            <select
              value={systemActionName}
              onChange={(e) => setSystemActionName(e.target.value as any)}
            >
              <option value="notifications">下拉通知栏</option>
              <option value="quick_settings">展开快捷面板</option>
              <option value="dismiss_notifications">收起通知栏</option>
              <option value="split_screen">切换分屏</option>
              <option value="take_screenshot">系统截屏</option>
              <option value="app_switch">切回上个应用</option>
            </select>
          </label>
        )}
        {manualKind === 'set_orientation' && (
          <label>
            屏幕方向
            <select
              value={orientationVal}
              onChange={(e) => setOrientationVal(e.target.value as any)}
            >
              <option value="auto">自动旋转</option>
              <option value="portrait">竖屏</option>
              <option value="landscape">横屏</option>
              <option value="portrait_reverse">倒置竖屏</option>
              <option value="landscape_reverse">反向横屏</option>
            </select>
          </label>
        )}
        {manualKind === 'clipboard_set' && (
          <label>
            剪贴板文字
            <input
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              maxLength={1000}
            />
            <small>不要写入账户、验证码、密码或支付信息。</small>
          </label>
        )}
        {manualKind === 'gesture' && (
          <>
            <label>
              路径坐标 JSON
              <input value={gesturePath} onChange={(e) => setGesturePath(e.target.value)} />
              <small>
                连续路径点，例如
                [&#123;&quot;x&quot;:100,&quot;y&quot;:100&#125;,&#123;&quot;x&quot;:260,&quot;y&quot;:120&#125;,&#123;&quot;x&quot;:260,&quot;y&quot;:300&#125;]
              </small>
            </label>
            {coordField('duration', '持续毫秒')}
          </>
        )}
        {manualKind === 'key' && (
          <label>
            设备按键
            <select value={key} onChange={(e) => setKey(e.target.value)}>
              <option value="back">返回</option>
              <option value="home">主页</option>
              <option value="enter">确认键</option>
              <option value="recent">最近任务</option>
              <option value="volume_up">音量+</option>
              <option value="volume_down">音量-</option>
              <option value="backspace">退格（单次确认）</option>
              <option value="power">电源（单次确认）</option>
              <option value="volume_mute">静音</option>
              <option value="forward_delete">向前删除（单次确认）</option>
              <option value="dpad_up">方向上</option>
              <option value="dpad_down">方向下</option>
              <option value="dpad_left">方向左</option>
              <option value="dpad_right">方向右</option>
              <option value="dpad_center">方向确认（单次确认）</option>
              <option value="tab">Tab（单次确认）</option>
              <option value="space">空格（单次确认）</option>
              <option value="escape">Esc（单次确认）</option>
              <option value="menu">菜单（单次确认）</option>
              <option value="search">搜索（单次确认）</option>
              <option value="page_up">上一页（单次确认）</option>
              <option value="page_down">下一页（单次确认）</option>
              <option value="media_play_pause">播放/暂停（单次确认）</option>
              <option value="media_stop">停止播放（单次确认）</option>
              <option value="media_next">下一首（单次确认）</option>
              <option value="media_previous">上一首（单次确认）</option>
              <option value="camera">相机（单次确认）</option>
            </select>
          </label>
        )}
        {['tap-node', 'text'].includes(manualKind) && (
          <label>
            已观察的非密码节点
            <select value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
              <option value="">请选择节点</option>
              {nodes
                .filter((n: any) => (manualKind === 'text' ? n.editable : n.clickable))
                .map((n: any) => (
                  <option key={n.id} value={n.id}>
                    {n.text || n.description || n.resourceId || n.id}
                  </option>
                ))}
            </select>
          </label>
        )}
        {manualKind === 'text' && (
          <label>
            输入文字
            <input
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              maxLength={500}
            />
            <small>不要输入账户、验证码、密码或支付信息。</small>
          </label>
        )}
        {manualKind === 'launch' && (
          <label>
            应用包名
            <input
              list="pl-app-packages"
              value={launchPackage}
              onChange={(e) => setLaunchPackage(e.target.value)}
              placeholder="例如 com.tencent.mobileqq"
            />
            <datalist id="pl-app-packages">
              {config.allowApps
                .filter((p: string) => !config.denyApps.includes(p))
                .map((p: string) => (
                  <option key={p} value={p} />
                ))}
            </datalist>
            <small>白名单为空时，可以填任意已安装的应用。</small>
          </label>
        )}
        {manualKind === 'open_url' && (
          <label>
            要打开的链接
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com 或 market://details?id=…"
            />
            <small>只接受 http、https 或 market 链接，打开后可能进入浏览器或应用商店。</small>
          </label>
        )}
        {manualKind === 'speak' && (
          <label>
            手机要朗读的文字
            <textarea
              rows={3}
              value={manualText}
              maxLength={500}
              onChange={(e) => setManualText(e.target.value)}
            />
            <small>需要开启语音能力并安装内置桥接；手机会发出声音。</small>
          </label>
        )}
        {manualKind === 'listen' && (
          <label>
            单次听写时长（毫秒）
            <input
              type="number"
              min={1000}
              max={20000}
              step={1000}
              value={listenDuration}
              onChange={(e) => setListenDuration(Number(e.target.value))}
            />
            <small>1000–20000 毫秒，录完返回文字。</small>
          </label>
        )}
        {coordinateAction && (
          <>
            {coordField('x', '起点 X')}
            {coordField('y', '起点 Y')}
            {manualKind === 'multi_tap' && (
              <label>
                连点次数（2–10）
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={tapCount}
                  onChange={(e) => setTapCount(Number(e.target.value))}
                />
              </label>
            )}
            {(manualKind === 'swipe' || manualKind === 'drag_slider') && (
              <>
                {coordField('x2', '终点 X')}
                {coordField('y2', '终点 Y')}
                {coordField('duration', '滑动毫秒')}
              </>
            )}
            {manualKind === 'long_press' && coordField('duration', '长按毫秒（500–3000）')}
          </>
        )}
      </div>
      {['speak', 'listen'].includes(manualKind) && (!config.allowVoice || !voiceInstalled) && (
        <p className="help">
          请先在「设置」开启语音能力、保存并安装内置语音桥接；安装会暂停自主活动。首次听写还需要手机上的麦克风授权。
        </p>
      )}
      <pre>{JSON.stringify(action, null, 2)}</pre>
      {requiresConfirmation && (
        <label className="check">
          <input
            type="checkbox"
            checked={manualConsent}
            onChange={(e) => setManualConsent(e.target.checked)}
          />
          {manualSendConfirmation
            ? '我确认本次操作会把当前编辑的消息发送到当前应用会话。'
            : manualKind === 'listen'
              ? '我同意手机现在听写一次。'
              : manualKind === 'speak'
                ? '我确认通过手机朗读上述文字。'
                : manualKind === 'open_url'
                  ? '我确认打开这个链接。'
                  : '我核对过动作和画面，只执行这一次。改动或刷新后需要重新勾选。'}
        </label>
      )}
      <button
        disabled={
          busy ||
          !manualAllowed ||
          (requiresConfirmation && !manualConsent) ||
          (['tap-node', 'text'].includes(manualKind) && !nodeId) ||
          (manualKind === 'launch' && !launchPackage.trim()) ||
          (manualKind === 'open_url' && !/^(https?:\/\/|market:\/\/)\S+$/i.test(url)) ||
          (['speak', 'listen'].includes(manualKind) && (!config.allowVoice || !voiceInstalled)) ||
          (manualKind === 'speak' && !manualText.trim()) ||
          (manualKind === 'listen' &&
            (!Number.isInteger(listenDuration) || listenDuration < 1000 || listenDuration > 20000))
        }
        onClick={() =>
          run(async () => {
            setManualConsent(false);
            setManualResult(null);
            const result = await execute(action, requiresConfirmation && manualConsent);
            if (result === undefined) return;
            setManualResult(result);
            await refresh();
          })
        }
      >
        执行这一次人工动作
      </button>
      {manualResult !== null && (
        <div role="status">
          <h3>执行结果</h3>
          {typeof manualResult?.result?.transcript === 'string' && (
            <p className="prose">听写：{manualResult.result.transcript || '本次未识别到文字'}</p>
          )}
          <pre>{JSON.stringify(manualResult, null, 2)}</pre>
          <small>
            这只说明手机收到了命令，实际效果请看返回的画面。
          </small>
        </div>
      )}
    </section>
  ) : null;
}
