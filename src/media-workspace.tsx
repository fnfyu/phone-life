import React, { useEffect, useRef, useState } from 'react';
import {
  assetSize,
  evidenceText,
  humanAssetKind,
  humanAssetOrigin,
  humanDateTime,
  humanHearingSource,
  humanHearingState,
} from './client-format.js';
import type { Rpc } from './settings-rpc.js';
import type { Config } from './types.js';

type PersonalAsset = {
  id: string;
  title: string;
  kind: string;
  mime: string;
  bytes: number;
  tags: string[];
  origin: unknown;
  createdAt: string;
  shareable: boolean;
  phonePath?: string;
  note?: string;
  sourceApp?: string;
  sourceConversation?: string;
  captureKind?: string;
};
type RemoteStatus = { value?: any; error?: string };
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const statusFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown|未知|未实现|not supported|not.*registered|unsupported/i.test(message)
    ? '这个功能还不可用，升级后再试。'
    : '读取失败：' + message;
};
const audioFile = (file: File) =>
  file.type.startsWith('audio/') || /\.(wav|mp3|m4a|flac|ogg|opus|aac)$/i.test(file.name);
const base64Bytes = (data: unknown, expected?: number) => {
  if (
    typeof data !== 'string' ||
    !data ||
    data.length > Math.ceil(MAX_ASSET_BYTES / 3) * 4 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    throw new Error('预览数据不是有界规范 base64。');
  const binary = atob(data);
  if (
    binary.length > MAX_ASSET_BYTES ||
    (expected !== undefined &&
      (!Number.isInteger(expected) || expected < 1 || expected !== binary.length))
  )
    throw new Error('预览文件大小不匹配或超过16 MiB。');
  if (btoa(binary) !== data) throw new Error('预览数据编码无效。');
  const buffer = new ArrayBuffer(binary.length),
    bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return buffer;
};
const fileData = async (file: File) => {
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > MAX_ASSET_BYTES)
    throw new Error('请选择1字节至16 MiB的文件。');
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength !== file.size || buffer.byteLength > MAX_ASSET_BYTES)
    throw new Error('文件大小已变化或超过16 MiB。');
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
};
const admitReading = (value: any) => {
  if (
    !value ||
    !Array.isArray(value.units) ||
    value.units.length > 3 ||
    !Array.isArray(value.frames) ||
    value.frames.length > 3
  )
    throw new Error('原件读取回执无效或超过每次3单元/帧上限。');
  for (const frame of value.frames) {
    if (frame?.phoneActionable !== false || frame?.mime !== 'image/png')
      throw new Error('原件帧没有明确只读来源，不能用作手机操作画面。');
    const bytes = new Uint8Array(base64Bytes(frame.data));
    if (
      bytes.length < 8 ||
      [137, 80, 78, 71, 13, 10, 26, 10].some((byte, index) => bytes[index] !== byte)
    )
      throw new Error('原件帧不是PNG数据。');
  }
  return value;
};
export function useMediaWorkspace({
  active,
  rpc,
  config,
  setConfig,
  state,
  busy,
  run,
  setNotice,
}: {
  active: string;
  rpc: Rpc;
  config: Config | null;
  setConfig: React.Dispatch<React.SetStateAction<Config | null>>;
  state: any;
  busy: boolean;
  run: (fn: () => Promise<any>) => Promise<any>;
  setNotice: (message: string) => void;
}) {
  const [assets, setAssets] = useState<PersonalAsset[]>([]),
    [assetsLoaded, setAssetsLoaded] = useState(false),
    [assetError, setAssetError] = useState('');
  const [hearingStatus, setHearingStatus] = useState<RemoteStatus>({}),
    [readingStatus, setReadingStatus] = useState<RemoteStatus>({}),
    [voiceStatus, setVoiceStatus] = useState<RemoteStatus>({}),
    [charVoiceStatus, setCharVoiceStatus] = useState<RemoteStatus>({});
  const [readingAssetId, setReadingAssetId] = useState(''),
    [readingResult, setReadingResult] = useState<{ assetId: string; value: any } | null>(null),
    [voiceSourceId, setVoiceSourceId] = useState(''),
    [voiceMode, setVoiceMode] = useState<'speech' | 'singing'>('speech'),
    [voiceResult, setVoiceResult] = useState<any>(null);
  const [speakText, setSpeakText] = useState(''),
    [speakEmotion, setSpeakEmotion] = useState(''),
    [speakResult, setSpeakResult] = useState<any>(null),
    [songTitle, setSongTitle] = useState(''),
    [songQuery, setSongQuery] = useState(''),
    [songSourceAssetId, setSongSourceAssetId] = useState(''),
    [songPitchShift, setSongPitchShift] = useState(0),
    [songKeepAccompaniment, setSongKeepAccompaniment] = useState(false),
    [songLyrics, setSongLyrics] = useState(''),
    [songStyle, setSongStyle] = useState(''),
    [songResult, setSongResult] = useState<any>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null),
    [uploadTitle, setUploadTitle] = useState(''),
    [uploadReference, setUploadReference] = useState(false),
    [referenceAuthorized, setReferenceAuthorized] = useState(false),
    [preview, setPreview] = useState<{ id: string; url: string; mime: string } | null>(null);
  const mounted = useRef(false),
    assetRequest = useRef(0),
    livingRequest = useRef(0),
    readingRequest = useRef(0),
    voiceRequest = useRef(0),
    uploadRequest = useRef(0),
    previewRequest = useRef(0),
    previewUrl = useRef<string | null>(null),
    uploadInput = useRef<HTMLInputElement | null>(null);
  const refreshAssets = async (isActive: () => boolean = () => mounted.current) => {
    const request = ++assetRequest.current;
    try {
      const list = await rpc('assets-list');
      if (!Array.isArray(list)) throw new Error('素材列表格式不对。');
      if (isActive() && request === assetRequest.current) {
        setAssets(list);
        setAssetsLoaded(true);
        setAssetError('');
      }
    } catch (e) {
      if (isActive() && request === assetRequest.current)
        setAssetError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  };
  const refreshLiving = async (isActive: () => boolean = () => mounted.current) => {
    const request = ++livingRequest.current;
    const statuses = await Promise.all(
      ['hearing-state', 'reading-status', 'voice-status', 'character-voice-status'].map(
        async (method) => {
          try {
            return { value: await rpc(method) } as RemoteStatus;
          } catch (error) {
            return { error: statusFailure(error) } as RemoteStatus;
          }
        },
      ),
    );
    if (isActive() && request === livingRequest.current) {
      setHearingStatus(statuses[0]);
      setReadingStatus(statuses[1]);
      setVoiceStatus(statuses[2]);
      setCharVoiceStatus(statuses[3]);
    }
  };
  const releasePreview = () => {
    if (previewUrl.current) {
      URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    }
  };
  const previewAsset = (id: string) =>
    run(async () => {
      const request = ++previewRequest.current;
      const result = await rpc('asset-preview', { id });
      if (!mounted.current || request !== previewRequest.current) return;
      if (
        typeof result?.mime !== 'string' ||
        !(
          /^audio\/[a-z0-9.+-]+$/i.test(result.mime) ||
          /^image\/(png|jpeg|gif|webp)$/i.test(result.mime)
        )
      )
        throw new Error('此素材不支持内嵌预览，请使用原件阅读。');
      const bytes = base64Bytes(result.data, result.bytes);
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
      releasePreview();
      previewUrl.current = url;
      setPreview({ id, url, mime: result.mime });
    });
  const uploadAsset = () => {
    if (
      busy ||
      !uploadFile ||
      (uploadReference && (!audioFile(uploadFile) || !referenceAuthorized))
    )
      return;
    const file = uploadFile,
      asVoiceReference = uploadReference,
      authorized = referenceAuthorized,
      title = uploadTitle.trim() || file.name,
      request = ++uploadRequest.current;
    void run(async () => {
      const data = await fileData(file);
      if (!mounted.current || request !== uploadRequest.current) return;
      const kind = audioFile(file) ? 'audio' : file.type.startsWith('image/') ? 'image' : 'file';
      const result = await rpc('assets-upload', {
        title,
        filename: file.name,
        data,
        kind,
        asVoiceReference,
        referenceAuthorized: asVoiceReference && authorized,
      });
      if (!mounted.current || request !== uploadRequest.current) return;
      const asset = result?.asset ?? result;
      if (typeof asset?.id !== 'string') throw new Error('上传没有返回素材 ID，可能没成功。');
      if (asVoiceReference) {
        if (typeof result.voiceReferenceAssetId !== 'string')
          throw new Error('素材已上传，但未返回已保存参考音色；需要升级或核对后端。');
        setConfig((current) => ({
          ...current!,
          voiceReferenceAssetId: result.voiceReferenceAssetId,
        }));
      }
      setUploadFile(null);
      setUploadTitle('');
      setReferenceAuthorized(false);
      if (uploadInput.current) uploadInput.current.value = '';
      setNotice(asVoiceReference ? '参考音色已保存，素材仅自己可见。' : '素材已上传，仅自己可见。');
      await refreshAssets();
      await refreshLiving();
    });
  };
  const readOriginal = (cursor?: string) => {
    if (busy || !config?.allowAttachmentReading || !readingAssetId) return;
    const id = readingAssetId,
      request = ++readingRequest.current;
    void run(async () => {
      const value = admitReading(
        await rpc('reading-read', { id, ...(cursor ? { cursor } : {}), limit: 3 }),
      );
      if (!mounted.current || request !== readingRequest.current) return;
      setReadingResult({ assetId: id, value });
      await refreshLiving();
    });
  };
  const convertVoice = () => {
    if (busy || !voiceSourceId || !config?.voiceReferenceAssetId) return;
    const sourceId = voiceSourceId,
      referenceId = config.voiceReferenceAssetId,
      mode = voiceMode,
      request = ++voiceRequest.current;
    void run(async () => {
      setVoiceResult(null);
      const result = await rpc('voice-convert', { sourceId, referenceId, mode });
      if (!mounted.current || request !== voiceRequest.current) return;
      if (result?.status === 'converted' && typeof result.assetId !== 'string')
        throw new Error('转换没有返回音频素材 ID，可能没完成。');
      setVoiceResult(result);
      if (result?.status === 'converted') await refreshAssets();
      await refreshLiving();
    });
  };
  useEffect(() => {
    if (config?.voiceProvider === 'huggingface') setVoiceMode('singing');
  }, [config?.voiceProvider]);
  const currentHearing = state?.hearing ?? hearingStatus.value,
    currentReading = readingStatus.value ?? state?.reading,
    currentVoice = state?.voiceStudio ?? voiceStatus.value,
    currentCharVoice = charVoiceStatus.value ?? state?.characterVoice;
  const playOnPhone = (assetId: string) => {
    if (busy || !assetId) return;
    void run(async () => {
      const res = await rpc('character-voice-play-phone', { assetId });
      setNotice(
        res?.status === 'completed'
          ? '已在手机端播放完成。'
          : `手机播放状态：${res?.status ?? '已回执'}`,
      );
    });
  };
  const generateSpeech = () => {
    if (busy || !speakText.trim()) return;
    void run(async () => {
      setSpeakResult(null);
      const res = await rpc('character-voice-speak', {
        text: speakText.trim(),
        ...(speakEmotion ? { emotion: speakEmotion } : {}),
      });
      setSpeakResult(res);
      if (res?.ok) {
        setNotice(res.cached ? '命中已缓存语音，未消耗额度。' : '已合成角色语音并缓存。');
        await refreshAssets();
      }
      await refreshLiving();
    });
  };
  const isLocalCover = (config?.characterVoice?.singingProvider ?? 'local-cover') === 'local-cover';
  const generateSong = () => {
    if (busy) return;
    if (isLocalCover) {
      if (!songQuery.trim() && !songSourceAssetId && !songTitle.trim()) return;
      void run(async () => {
        setSongResult(null);
        const res = await rpc('character-voice-sing', {
          title: (songTitle.trim() || songQuery.trim() || '翻唱歌曲').slice(0, 240),
          ...(songQuery.trim() ? { songQuery: songQuery.trim() } : {}),
          ...(songSourceAssetId ? { sourceAssetId: songSourceAssetId } : {}),
          pitchShift: songPitchShift,
          keepAccompaniment: songKeepAccompaniment,
        });
        setSongResult(res);
        if (res?.ok) {
          setNotice(res.cached ? '命中已缓存翻唱，直接复用。' : '本地翻唱完成并已缓存。');
          await refreshAssets();
        }
        await refreshLiving();
      });
      return;
    }
    if (!songTitle.trim() || !songLyrics.trim()) return;
    void run(async () => {
      setSongResult(null);
      const res = await rpc('character-voice-sing', {
        title: songTitle.trim(),
        lyrics: songLyrics.trim(),
        ...(songStyle.trim() ? { style: songStyle.trim() } : {}),
      });
      setSongResult(res);
      if (res?.ok) {
        setNotice(res.cached ? '命中已缓存歌曲，未消耗额度。' : '已生成歌曲并缓存。');
        await refreshAssets();
      }
      await refreshLiving();
    });
  };
  const hearing = currentHearing?.status ?? currentHearing,
    hearingTranscript = Array.isArray(currentHearing?.transcript) ? currentHearing.transcript : [];
  const readingValue = readingResult?.assetId === readingAssetId ? readingResult.value : null;
  const leave = () => {
    ++assetRequest.current;
    ++previewRequest.current;
    ++readingRequest.current;
    ++livingRequest.current;
    releasePreview();
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      leave();
      ++voiceRequest.current;
      ++uploadRequest.current;
    };
  }, []);
  return {
    load: async (isActive: () => boolean) => {
      setPreview(null);
      await Promise.all([refreshAssets(isActive), refreshLiving(isActive)]);
    },
    leave,
    perceptionView:
      config && active === 'perception' ? (
        <div className="stack">
          <section>
            <h2>持续内部听觉</h2>
            <p className="help">
              听的是手机里正在播放的声音，不用麦克风。能不能听到，取决于系统录屏授权和应用本身是否允许录音。自动转写可能有错。
            </p>
            <button disabled={busy} onClick={() => run(() => refreshLiving())}>
              刷新感知与阅读状态
            </button>
            {hearingStatus.error && (
              <p className="error" role="alert">
                {hearingStatus.error}
              </p>
            )}
            <p>
              当前状态：
              <strong>
                {hearing?.active === true
                  ? '正在内部听取'
                  : hearing?.active === false
                    ? '当前未在持续听取'
                    : '尚未确认'}
              </strong>{' '}
              · {humanHearingState(hearing?.state)}
            </p>
            <p className="muted">
              来源：{humanHearingSource(hearing?.source)} · 麦克风：
              {hearing?.microphoneUsed === false
                ? '未使用'
                : hearing?.microphoneUsed === true
                  ? '已使用（需核对来源）'
                  : '未提供'}
              {hearing?.package ? ` · 应用：${hearing.package}` : ''}
            </p>
            <small>
              语音识别：{humanHearingState(hearing?.asrState)} · 原始音频：
              {hearing?.rawAudioSaved === false
                ? '不留存'
                : hearing?.rawAudioSaved === true
                  ? '已保存'
                  : '未知'}
            </small>
            {!hearingTranscript.length ? (
              <p className="empty">暂无转写内容。</p>
            ) : (
              hearingTranscript.map((entry: any, index: number) => (
                <article className="row" key={entry.seq ?? index}>
                  <strong>
                    {entry.kind === 'gap'
                      ? '音轨缺口'
                      : entry.kind === 'partial'
                        ? '未完成自动转写'
                        : '自动转写片段（可能有误）'}
                  </strong>
                  <p className="prose">
                    {entry.kind === 'gap'
                      ? '这段没听到。 ' + (entry.reason ?? '')
                      : entry.text}
                  </p>
                  <small>
                    {humanHearingSource(entry.source)} · {entry.startMs ?? '?'}–{entry.endMs ?? '?'} ms
                    {entry.uncertain ? ' · 尚不确定' : ''}
                  </small>
                </article>
              ))
            )}
            <details>
              <summary>查看实际听觉回执</summary>
              <pre>{evidenceText(currentHearing)}</pre>
            </details>
          </section>
          <section>
            <h2>附件原件阅读</h2>
            <p className="muted">
              从她的素材库里读文档原件，每次最多 3 段、3 张页面图，会记住读到哪里。
            </p>
            {readingStatus.error && (
              <p className="error" role="alert">
                {readingStatus.error}
              </p>
            )}
            <details>
              <summary>查看持久阅读进度</summary>
              <pre>{evidenceText(currentReading)}</pre>
            </details>
            <label>
              选择原件
              <select
                disabled={busy}
                value={readingAssetId}
                onChange={(event) => {
                  ++readingRequest.current;
                  setReadingAssetId(event.target.value);
                  setReadingResult(null);
                }}
              >
                <option value="">选择个人库中的原件</option>
                {assets
                  .filter((asset) => asset.kind !== 'audio' && !asset.mime.startsWith('audio/'))
                  .map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.title} · {humanAssetKind(asset.kind, asset.mime)}
                    </option>
                  ))}
              </select>
            </label>
            {!config.allowAttachmentReading && (
              <p className="help">需要先在设置里开启附件原件阅读。</p>
            )}
            <div className="controls">
              <button
                disabled={busy || !config.allowAttachmentReading || !readingAssetId}
                onClick={() => readOriginal()}
              >
                读取原件片段（最多3单元）
              </button>
              <button
                disabled={busy || !config.allowAttachmentReading || !readingValue?.nextCursor}
                onClick={() => readOriginal(readingValue?.nextCursor)}
              >
                继续读取下一部分
              </button>
            </div>
            {readingValue && (
              <div>
                <h3>本次原件读取</h3>
                <p>
                  覆盖：
                  {typeof readingValue.coverage?.ratio === 'number' &&
                  Number.isFinite(readingValue.coverage.ratio)
                    ? Math.round(Math.max(0, Math.min(1, readingValue.coverage.ratio)) * 100) + '%'
                    : '未提供'}{' '}
                  · 已读单元 {readingValue.coverage?.readUnits ?? '?'} /{' '}
                  {readingValue.coverage?.totalUnits ?? '?'} · 范围{' '}
                  {readingValue.coverage?.scope ?? '未提供'}
                </p>
                <p>
                  {readingValue.complete === true ? '已读完' : '还没读完'}
                </p>
                {readingValue.units.map((unit: any, index: number) => (
                  <article className="row" key={unit.id ?? index}>
                    <h3>{unit.label || '原件单元'}</h3>
                    <small>
                      第 {unit.part ?? '?'} / {unit.parts ?? '?'} 段
                    </small>
                    <p className="prose">{unit.text}</p>
                  </article>
                ))}
                {readingValue.frames.map((frame: any, index: number) => (
                  <figure key={frame.ref ?? index}>
                    <img
                      className="attachment-frame"
                      loading="lazy"
                      src={'data:image/png;base64,' + frame.data}
                      alt={`原件第 ${index + 1} 页`}
                    />
                  </figure>
                ))}
                {!!readingValue.unsupported?.length && (
                  <div className="help">
                    <strong>未支持或未覆盖的内容</strong>
                    <pre>{evidenceText(readingValue.unsupported)}</pre>
                  </div>
                )}
                <details>
                  <summary>来源与覆盖证据</summary>
                  <pre>
                    {evidenceText({
                      evidence: readingValue.evidence,
                      coverage: readingValue.coverage,
                    })}
                  </pre>
                </details>
              </div>
            )}
          </section>
        </div>
      ) : null,
    assetsView:
      config && active === 'assets' ? (
        <div className="stack">
          <section>
            <h2>她的个人素材</h2>
            <p className="prose">她保存、收藏和自己做的表情、图片、文件和音频都在这里。</p>
            <p className="help">标为“可分享”的素材她可以在聊天里发出去，“仅自己可见”的不会。</p>
            <button disabled={busy} onClick={() => run(() => refreshAssets())}>
              刷新素材
            </button>
            {assetError && (
              <p role="alert" className="error">
                {assetError}
              </p>
            )}
            {preview && preview.url === previewUrl.current && (
              <div className="help">
                <h3>
                  本地预览 · {assets.find((asset) => asset.id === preview.id)?.title || preview.id}
                </h3>
                {preview.mime.startsWith('audio/') ? (
                  <audio controls preload="none" src={preview.url}>
                    当前浏览器无法播放这份音频。
                  </audio>
                ) : (
                  <img
                    className="attachment-frame"
                    src={preview.url}
                    alt="选中的个人图片素材预览"
                  />
                )}
                <button
                  disabled={busy}
                  onClick={() => {
                    ++previewRequest.current;
                    releasePreview();
                    setPreview(null);
                  }}
                >
                  关闭预览
                </button>
              </div>
            )}
            {!assets.length ? (
              <p className="empty">
                {!assetsLoaded
                  ? '正在读取素材…'
                  : '还没有素材。'}
              </p>
            ) : (
              assets.map((asset) => (
                <article className="row" key={asset.id}>
                  <h3>{asset.title || '未命名素材'}</h3>
                  <p>
                    <strong>{asset.shareable ? '可分享' : '仅自己可见'}</strong> ·{' '}
                    {humanAssetKind(asset.kind, asset.mime)} · {assetSize(asset.bytes)} ·{' '}
                    {humanAssetOrigin(asset.origin)}
                  </p>
                  {((Array.isArray(asset.tags) && asset.tags.length > 0) || asset.note) && (
                    <p className="prose">
                      {Array.isArray(asset.tags) && asset.tags.length > 0
                        ? `标签：${asset.tags.join('、')}`
                        : ''}
                      {Array.isArray(asset.tags) && asset.tags.length > 0 && asset.note ? ' · ' : ''}
                      {asset.note || ''}
                    </p>
                  )}
                  <small>记录于 {humanDateTime(asset.createdAt)}</small>
                  {(/^audio\//.test(asset.mime) ||
                    /^image\/(png|jpeg|gif|webp)$/.test(asset.mime)) && (
                    <button disabled={busy} onClick={() => previewAsset(asset.id)}>
                      {asset.mime.startsWith('audio/') ? '试听素材' : '预览图片'}
                    </button>
                  )}
                  <details>
                    <summary>详情</summary>
                    <small>
                      格式：{asset.kind} / {asset.mime} · 原始来源：
                      {typeof asset.origin === 'string'
                        ? asset.origin
                        : asset.origin == null
                          ? '未提供'
                          : JSON.stringify(asset.origin)}
                      {' · '}编号：{asset.id}
                      {asset.phonePath ? ` · 手机位置：${asset.phonePath}` : ''}
                    </small>
                  </details>
                </article>
              ))
            )}
            <details>
              <summary>可选：上传自己的素材或授权参考音色</summary>
              <p className="muted">
                单个文件不超过16
                MiB，上传后默认仅自己可见。参考音色请用你有权使用的音频。
              </p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  uploadAsset();
                }}
              >
                <label>
                  选择本地文件
                  <input
                    ref={uploadInput}
                    type="file"
                    disabled={busy}
                    onChange={(event) => {
                      setUploadFile(event.target.files?.[0] ?? null);
                      setReferenceAuthorized(false);
                    }}
                  />
                </label>
                <label>
                  素材标题（可选）
                  <input
                    disabled={busy}
                    maxLength={240}
                    value={uploadTitle}
                    onChange={(event) => setUploadTitle(event.target.value)}
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={uploadReference}
                    onChange={(event) => {
                      setUploadReference(event.target.checked);
                      setReferenceAuthorized(false);
                    }}
                  />
                  作为参考音色：上传后将此音频设为她的参考音色
                </label>
                {uploadReference && (
                  <>
                    <label className="check">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={referenceAuthorized}
                        onChange={(event) => setReferenceAuthorized(event.target.checked)}
                      />
                      我有这段音频的使用权，同意用作参考音色
                    </label>
                    <small>
                      参考音频不能是静音，上传后会检查时长和格式。
                    </small>
                  </>
                )}
                <button
                  type="submit"
                  className="primary"
                  disabled={
                    busy ||
                    !uploadFile ||
                    (uploadReference && (!audioFile(uploadFile) || !referenceAuthorized))
                  }
                >
                  上传素材
                </button>
              </form>
            </details>
          </section>
          <section>
            <h2>说话与唱歌（角色音色）</h2>
            <p className="help">
              用角色专属音色合成语音或凭歌词直接生成歌曲，并自动缓存复用（说话按上限淘汰最久未用，歌曲无数量上限、按久未用定期清理）。生成的音频可在聊天里按住发成语音条，也可在此试听。
            </p>
            <p className="help">
              状态：
              {!config.allowCharacterVoice
                ? '尚未开启（请在「设置 → 感知与声音」开启角色声音与唱歌）'
                : `说话（${currentCharVoice?.speech?.provider === 'dashscope' ? '百炼' : 'MiniMax'} ${currentCharVoice?.speech?.model ?? ''}）：${currentCharVoice?.speech?.ready ? '就绪' : currentCharVoice?.speech?.needsVoiceId ? '缺少专属 voice_id' : '缺密钥'} · 唱歌（${currentCharVoice?.singing?.provider === 'local-cover' ? '本地翻唱 Seed-VC' : currentCharVoice?.singing?.provider === 'kie-suno' ? 'kie.ai Suno' : 'MiniMax'}）：${currentCharVoice?.singing?.ready ? '就绪' : currentCharVoice?.singing?.provider === 'local-cover' ? (currentCharVoice?.singing?.referenceReady ? '缺少本地声音环境' : '缺参考音色') : '缺密钥'} · 说话缓存 ${currentCharVoice?.cache?.speechCount ?? 0}/${currentCharVoice?.cache?.speechLimit ?? 200} · 歌曲缓存 ${currentCharVoice?.cache?.songCount ?? 0} 首 · 累计复用 ${currentCharVoice?.cache?.totalHits ?? 0} 次`}
            </p>
            {(['speech', 'singing'] as const).map((scope) => {
              const err = currentCharVoice?.lastErrors?.[scope];
              if (!err) return null;
              return (
                <div key={scope} className="banner warn" role="status">
                  <strong>
                    {scope === 'speech' ? '说话上游状态' : '唱歌上游状态'}：{err.message}
                  </strong>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await rpc('character-voice-clear-error', { scope });
                        await refreshLiving();
                      })
                    }
                  >
                    清除提醒
                  </button>
                </div>
              );
            })}
            <div className="formgrid">
              <div className="stack">
                <h3>说一句话</h3>
                <label>
                  要说的内容
                  <textarea
                    rows={3}
                    maxLength={1000}
                    disabled={busy}
                    value={speakText}
                    onChange={(e) => setSpeakText(e.target.value)}
                    placeholder="例如：主人今天辛苦啦，要不要听小鲸鱼唱歌呀～"
                  />
                </label>
                <label>
                  语气（可选）
                  <select
                    disabled={busy}
                    value={speakEmotion}
                    onChange={(e) => setSpeakEmotion(e.target.value)}
                  >
                    <option value="">自然默认</option>
                    <option value="happy">开心</option>
                    <option value="sad">委屈 / 低落</option>
                    <option value="calm">温柔平静</option>
                    <option value="surprised">惊讶</option>
                    <option value="angry">小傲娇 / 生气</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !config.allowCharacterVoice || !speakText.trim()}
                  onClick={generateSpeech}
                >
                  生成语音
                </button>
                {speakResult && (
                  <div role="status">
                    <p>
                      {speakResult.ok
                        ? `${speakResult.cached ? '命中缓存' : '已合成'}（${speakResult.durationMs ? `${Math.round(speakResult.durationMs / 1000)} 秒` : '音频就绪'}）`
                        : `未能生成：${speakResult.message}`}
                    </p>
                    {speakResult.ok && speakResult.assetId && (
                      <div className="row">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => previewAsset(speakResult.assetId)}
                        >
                          浏览器试听
                        </button>
                        <button
                          type="button"
                          disabled={busy || !config.serial}
                          onClick={() => playOnPhone(speakResult.assetId)}
                        >
                          手机外放
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="stack">
                <h3>{isLocalCover ? '翻唱一首歌（本地 Seed-VC）' : '唱一首歌'}</h3>
                {isLocalCover ? (
                  <>
                    <label>
                      歌名 / 歌手 / B站链接（自动搜原曲或匹配本地歌单）
                      <input
                        maxLength={300}
                        disabled={busy}
                        value={songQuery}
                        onChange={(e) => setSongQuery(e.target.value)}
                        placeholder="例如：小幸运 田馥甄 或粘贴歌曲链接"
                      />
                    </label>
                    <label>
                      或直接选择已有音频素材翻唱（可选）
                      <select
                        disabled={busy}
                        value={songSourceAssetId}
                        onChange={(e) => setSongSourceAssetId(e.target.value)}
                      >
                        <option value="">按上方歌名搜索 / 本地歌单匹配</option>
                        {assets
                          .filter((asset) => asset.kind === 'audio' && asset.mime.startsWith('audio/'))
                          .map((asset) => (
                            <option key={asset.id} value={asset.id}>
                              {asset.title}
                            </option>
                          ))}
                      </select>
                    </label>
                    <div className="formgrid">
                      <label>
                        成品歌名（可选，留空自动命名）
                        <input
                          maxLength={240}
                          disabled={busy}
                          value={songTitle}
                          onChange={(e) => setSongTitle(e.target.value)}
                          placeholder="例如：小幸运（翻唱版）"
                        />
                      </label>
                      <label>
                        升降调半音（-12..12）
                        <input
                          type="number"
                          min={-12}
                          max={12}
                          step={1}
                          disabled={busy}
                          value={songPitchShift}
                          onChange={(e) => setSongPitchShift(Number(e.target.value))}
                        />
                      </label>
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={songKeepAccompaniment}
                        onChange={(e) => setSongKeepAccompaniment(e.target.checked)}
                      />
                      保留原曲伴奏（不勾选则为纯人声清唱，发语音条更清晰）
                    </label>
                    {Array.isArray(currentCharVoice?.singing?.localSongs) &&
                      currentCharVoice.singing.localSongs.length > 0 && (
                        <small className="muted">
                          本地歌单已发现 {currentCharVoice.singing.localSongsCount} 首，例如：
                          {currentCharVoice.singing.localSongs
                            .slice(0, 5)
                            .map((s: any) => s.title)
                            .join('、')}
                        </small>
                      )}
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busy ||
                        !config.allowCharacterVoice ||
                        (!songQuery.trim() && !songSourceAssetId && !songTitle.trim())
                      }
                      onClick={generateSong}
                    >
                      开始本地翻唱
                    </button>
                  </>
                ) : (
                  <>
                    <label>
                      歌曲名称
                      <input
                        maxLength={240}
                        disabled={busy}
                        value={songTitle}
                        onChange={(e) => setSongTitle(e.target.value)}
                        placeholder="例如：深海小鲸鱼晚安曲"
                      />
                    </label>
                    <label>
                      曲风描述（可选，留空沿用默认风格）
                      <input
                        maxLength={240}
                        disabled={busy}
                        value={songStyle}
                        onChange={(e) => setSongStyle(e.target.value)}
                        placeholder="例如：轻快日系动漫流行，清亮吉他与钢琴"
                      />
                    </label>
                    <label>
                      歌词（可用 [verse] / [chorus] 分段）
                      <textarea
                        rows={4}
                        maxLength={3500}
                        disabled={busy}
                        value={songLyrics}
                        onChange={(e) => setSongLyrics(e.target.value)}
                        placeholder={'[verse]\n星光落在蓝色海面\n小鲸鱼轻轻摇着尾巴\n[chorus]\n晚安呀最喜欢的人'}
                      />
                    </label>
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busy || !config.allowCharacterVoice || !songTitle.trim() || !songLyrics.trim()
                      }
                      onClick={generateSong}
                    >
                      生成歌曲
                    </button>
                  </>
                )}
                {songResult && (
                  <div role="status">
                    <p>
                      {songResult.ok
                        ? `${songResult.cached ? '命中缓存' : '已唱完并缓存'}（${songResult.durationMs ? `${Math.round(songResult.durationMs / 1000)} 秒` : '音频就绪'}）`
                        : `未能生成：${songResult.message}`}
                    </p>
                    {songResult.ok && songResult.assetId && (
                      <div className="row">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => previewAsset(songResult.assetId)}
                        >
                          浏览器试听
                        </button>
                        <button
                          type="button"
                          disabled={busy || !config.serial}
                          onClick={() => playOnPhone(songResult.assetId)}
                        >
                          手机外放
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
            {Array.isArray(currentCharVoice?.cachedSongs) &&
              currentCharVoice.cachedSongs.length > 0 && (
                <div className="stack">
                  <h3>已缓存歌单（{currentCharVoice.cache?.songCount ?? currentCharVoice.cachedSongs.length} 首）</h3>
                  <ul className="list">
                    {currentCharVoice.cachedSongs.map((song: any) => (
                      <li key={song.assetId}>
                        <div className="row">
                          <strong>{song.title}</strong>
                          <small className="muted">
                            {song.durationMs ? `${Math.round(song.durationMs / 1000)} 秒` : '歌曲'}
                            {' · '}复用 {song.hitCount ?? 0} 次
                          </small>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => previewAsset(song.assetId)}
                          >
                            试听
                          </button>
                          <button
                            type="button"
                            disabled={busy || !config.serial}
                            onClick={() => playOnPhone(song.assetId)}
                          >
                            手机外放
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            <div className="row">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await rpc('character-voice-cache-cleanup', { force: true });
                    setNotice(
                      `整理完成：清理说话 ${r?.result?.removedSpeech ?? 0} 条、过期歌曲 ${r?.result?.removedSongs ?? 0} 首。`,
                    );
                    await refreshAssets();
                    await refreshLiving();
                  })
                }
              >
                清理过期缓存
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await rpc('character-voice-cache-clear', { scope: 'speech' });
                    setNotice(`已清空 ${r?.result?.removed ?? 0} 条说话缓存。`);
                    await refreshAssets();
                    await refreshLiving();
                  })
                }
              >
                清空说话缓存
              </button>
            </div>
          </section>
          <section>
            <h2>她的声音 · 音色转换（本地/云端）</h2>
            <p className="help">
              把已有的说话或唱歌音频转成参考音色；云端模式会把这两段音频上传到 Hugging
              Face Seed-VC。转换结果存为仅自己可见的音频素材。
            </p>
            {config.voiceProvider === 'huggingface' && (
              <p className="help">
                当前云端：Hugging Face {currentVoice?.space ?? 'Plachta/Seed-VC'} ·{' '}
                {config.allowCloudVoice ? '已允许上传' : '尚未允许上传'} ·{' '}
                {currentVoice?.apiKeyConfigured
                  ? '已发现 API token'
                  : '未发现 HF_TOKEN（公开 Space 仍可能排队或受限）'}
              </p>
            )}
            {voiceStatus.error && (
              <p className="error" role="alert">
                {voiceStatus.error}
              </p>
            )}
            <button disabled={busy} onClick={() => run(() => refreshLiving())}>
              刷新转换服务状态
            </button>
            <details>
              <summary>转换服务详情</summary>
              <pre>{evidenceText(currentVoice)}</pre>
            </details>
            <label>
              转换源音频
              <select
                disabled={busy}
                value={voiceSourceId}
                onChange={(event) => {
                  setVoiceSourceId(event.target.value);
                  setVoiceResult(null);
                }}
              >
                <option value="">选择已有个人音频</option>
                {assets
                  .filter((asset) => asset.kind === 'audio' && asset.mime.startsWith('audio/'))
                  .map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.title}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              转换模式
              <select
                disabled={busy}
                value={voiceMode}
                onChange={(event) => {
                  setVoiceMode(event.target.value === 'singing' ? 'singing' : 'speech');
                  setVoiceResult(null);
                }}
              >
                <option value="speech" disabled={config.voiceProvider === 'huggingface'}>
                  语音音色转换（仅本地）
                </option>
                <option value="singing">已有歌声音色转换</option>
              </select>
            </label>
            <label>
              当前参考音色素材 ID
              <input
                readOnly
                value={config.voiceReferenceAssetId ?? ''}
                placeholder="待提供参考音色"
              />
            </label>
            {!config.voiceReferenceAssetId && (
              <p className="help">
                还没有参考音色，先在上方上传一段音频并勾选“作为参考音色”。
              </p>
            )}
            <button
              disabled={busy || !voiceSourceId || !config.voiceReferenceAssetId}
              onClick={convertVoice}
            >
              开始{config.voiceProvider === 'huggingface' ? '云端' : '本地'}音色转换
            </button>
            {voiceResult && (
              <div role="status">
                <h3>转换结果</h3>
                <p>
                  {voiceResult.status === 'converted'
                    ? '已完成音色转换，可以点击下方试听。'
                    : `转换状态：${voiceResult.status ?? '已收到回执'}`}
                </p>
                {voiceResult.status === 'converted' && typeof voiceResult.assetId === 'string' && (
                  <button disabled={busy} onClick={() => previewAsset(voiceResult.assetId)}>
                    试听转换结果
                  </button>
                )}
                <small>转换后的音频可在个人素材中试听。</small>
                <details>
                  <summary>查看原始回执</summary>
                  <pre>{evidenceText(voiceResult)}</pre>
                </details>
              </div>
            )}
          </section>
        </div>
      ) : null,
  };
}
