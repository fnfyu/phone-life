import type { Runtime } from './runtime.js';
import type { Store } from './store.js';

export function createContentHandlers({
  store,
  runtime,
}: {
  store: Store;
  runtime: Runtime;
}): Record<string, (payload: any, signal: AbortSignal) => Promise<unknown>> {
  return {
    'assets-list': async (payload, signal) => {
      let value: unknown;
      value = runtime.assets.list();
      return value;
    },
    'assets-note': async (payload, signal) => {
      let value: unknown;
      const { id, note, tags, sourceApp, sourceConversation, captureKind, sourceEventIds } =
        payload ?? {};
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        (note !== undefined && typeof note !== 'string') ||
        (tags !== undefined &&
          (!Array.isArray(tags) || tags.some((tag: any) => typeof tag !== 'string'))) ||
        (sourceApp !== undefined && !['qq', 'wechat', 'gallery', 'host'].includes(sourceApp)) ||
        (sourceConversation !== undefined && typeof sourceConversation !== 'string') ||
        (captureKind !== undefined &&
          !['original', 'animated-sticker', 'static-image', 'screenshot'].includes(captureKind)) ||
        (sourceEventIds !== undefined &&
          (!Array.isArray(sourceEventIds) ||
            sourceEventIds.some((event: any) => !Number.isSafeInteger(event))))
      )
        throw new Error('素材备注参数无效');
      value = runtime.assets.annotate(id, {
        note,
        tags,
        sourceApp,
        sourceConversation,
        captureKind,
        sourceEventIds,
      });
      return value;
    },
    'assets-upload': async (payload, signal) => {
      let value: unknown;
      if (!store.config().dataConsent) throw new Error('请先明确授权本机内容处理');
      const { title, filename, data, kind, asVoiceReference, referenceAuthorized } = payload ?? {};
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        title.length > 240 ||
        typeof filename !== 'string' ||
        !filename.trim() ||
        filename.length > 240 ||
        /[\\/\u0000-\u001f]/.test(filename) ||
        typeof data !== 'string' ||
        !data ||
        data.length > Math.ceil((16 * 1024 * 1024) / 3) * 4 ||
        data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
      )
        throw new Error('素材上传格式无效或超过16 MiB');
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length < 1 || bytes.length > 16 * 1024 * 1024 || bytes.toString('base64') !== data)
        throw new Error('素材不是有界规范base64');
      if (kind !== undefined && !['audio', 'image', 'file', 'sticker'].includes(kind))
        throw new Error('素材类型无效');
      if (
        (asVoiceReference !== undefined && typeof asVoiceReference !== 'boolean') ||
        (referenceAuthorized !== undefined && typeof referenceAuthorized !== 'boolean')
      )
        throw new Error('参考音色授权字段无效');
      value = runtime.content.ingest({
        title,
        filename,
        data: bytes,
        kind,
        asVoiceReference: asVoiceReference === true,
        referenceAuthorized: referenceAuthorized === true,
      });
      return value;
    },
    'asset-preview': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.id !== 'string') throw new Error('素材ID无效');
      value = runtime.content.preview(payload.id);
      return value;
    },
    'hearing-state': async (payload, signal) => {
      let value: unknown;
      value = runtime.snapshot().hearing ?? null;
      return value;
    },
    'reading-status': async (payload, signal) => {
      let value: unknown;
      value = runtime.content.readingStatus();
      return value;
    },
    'reading-read': async (payload, signal) => {
      let value: unknown;
      if (
        typeof payload?.id !== 'string' ||
        payload.id.length > 128 ||
        (payload.limit !== undefined &&
          (!Number.isInteger(payload.limit) || payload.limit < 1 || payload.limit > 3)) ||
        (payload.cursor !== undefined && typeof payload.cursor !== 'string')
      )
        throw new Error('原件读取参数无效');
      value = await runtime.content.read(payload.id, {
        ...(payload.cursor !== undefined ? { cursor: payload.cursor } : {}),
        limit: payload.limit,
      });
      return value;
    },
    'voice-status': async (payload, signal) => {
      let value: unknown;
      value = runtime.content.voiceStatus();
      return value;
    },
    'voice-convert': async (payload, signal) => {
      let value: unknown;
      if (
        typeof payload?.sourceId !== 'string' ||
        typeof payload?.mode !== 'string' ||
        !['speech', 'singing'].includes(payload.mode) ||
        (payload.referenceId !== undefined && typeof payload.referenceId !== 'string')
      )
        throw new Error('音色转换参数无效');
      value = await runtime.content.convert(
        payload.sourceId,
        payload.referenceId,
        payload.mode,
        signal,
      );
      return value;
    },
    'character-voice-status': async () => {
      return runtime.content.characterVoiceStatus();
    },
    'character-voice-speak': async (payload, signal) => {
      const text = typeof payload?.text === 'string' ? payload.text : '';
      const title =
        typeof payload?.title === 'string' && payload.title.trim()
          ? payload.title
          : text.trim().slice(0, 24);
      const emotion = typeof payload?.emotion === 'string' && payload.emotion ? payload.emotion : undefined;
      if (!text.trim() || text.length > 1000) throw new Error('说话文字须为 1–1000 字');
      return runtime.content.speakWithCharacter(title, text, emotion, signal);
    },
    'character-voice-sing': async (payload, signal) => {
      const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
      const lyrics = typeof payload?.lyrics === 'string' ? payload.lyrics : undefined;
      const style = typeof payload?.style === 'string' ? payload.style : undefined;
      const songQuery = typeof payload?.songQuery === 'string' ? payload.songQuery.trim() : undefined;
      const sourceAssetId =
        typeof payload?.sourceAssetId === 'string' && payload.sourceAssetId.trim()
          ? payload.sourceAssetId.trim()
          : undefined;
      const pitchShift =
        typeof payload?.pitchShift === 'number' && Number.isInteger(payload.pitchShift)
          ? payload.pitchShift
          : undefined;
      const keepAccompaniment =
        typeof payload?.keepAccompaniment === 'boolean' ? payload.keepAccompaniment : undefined;
      const isLocalCover = store.config().characterVoice.singingProvider === 'local-cover';
      if (!isLocalCover) {
        if (!title || title.length > 240) throw new Error('歌曲名称须为 1–240 字');
        if (!lyrics?.trim() || lyrics.length > 3500) throw new Error('歌词须为 1–3500 字');
      } else if (!title && !songQuery && !sourceAssetId) {
        throw new Error('请填写要翻唱的歌名、链接或选择本地音频素材');
      }
      return runtime.content.singSong(
        {
          title: title || songQuery || '翻唱歌曲',
          lyrics,
          style,
          songQuery,
          sourceAssetId,
          pitchShift,
          keepAccompaniment,
        },
        signal,
      );
    },
    'character-voice-cache-cleanup': async (payload) => {
      const result = runtime.content.cleanupCharacterVoiceCache(payload?.force === true);
      return { result, status: runtime.content.characterVoiceStatus() };
    },
    'character-voice-cache-clear': async (payload) => {
      const scope =
        payload?.scope === 'speech' || payload?.scope === 'song' ? payload.scope : 'all';
      const result = runtime.content.clearCharacterVoiceCache(scope);
      return { result, status: runtime.content.characterVoiceStatus() };
    },
    'character-voice-clear-error': async (payload) => {
      const scope =
        payload?.scope === 'speech' || payload?.scope === 'singing' ? payload.scope : 'all';
      runtime.content.clearCharacterVoiceError(scope);
      return runtime.content.characterVoiceStatus();
    },
    'character-voice-play-phone': async (payload, signal) => {
      if (!store.config().dataConsent) throw new Error('请先授权数据使用');
      if (typeof payload?.assetId !== 'string' || !/^[0-9a-f-]{36}$/.test(payload.assetId))
        throw new Error('音频素材 ID 无效');
      if (!runtime.device.playAudio) throw new Error('控制器不支持手机播放音频');
      const { asset } = runtime.assets.path(payload.assetId, false);
      if (asset.kind !== 'audio' || !asset.mime.startsWith('audio/'))
        throw new Error('该素材不是音频文件');
      return runtime.device.playAudio(asset.filename, asset.mime, signal);
    },
  };
}
