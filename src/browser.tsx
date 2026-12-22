import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AmbientCanvas } from './ambient-canvas.js';
import { PhoneLife } from './client.js';
import { PetOverlay } from './pet-overlay.js';
import type { RpcArgs, RpcResult, RpcResponse } from './settings-rpc.js';

const rpc = async <M extends string>(method: M, ...args: RpcArgs<M>): Promise<RpcResult<M>> => {
  const payload: unknown = args[0] ?? {};
  const response = await fetch('/api/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Phone-Life': '1' },
    body: JSON.stringify(payload),
  });
  const result: RpcResponse<RpcResult<M>> = await response.json();
  if (!result.ok) throw new Error(result.error?.message ?? 'Phone Life 请求失败');
  if (!response.ok) throw new Error('Phone Life 请求失败');
  return result.value;
};

function currentTod() {
  const h = new Date().getHours();
  if (h >= 5 && h < 9) return 'dawn';
  if (h >= 9 && h < 17) return 'day';
  if (h >= 17 && h < 21) return 'dusk';
  return 'night';
}

function AppRoot() {
  const [theme, setTheme] = useState(() => {
    try {
      return window.localStorage.getItem('phone-life-theme') || 'nebula';
    } catch {
      return 'nebula';
    }
  });
  const [ambientEnabled, setAmbientEnabled] = useState(() => {
    try {
      return window.localStorage.getItem('phone-life-ambient') !== 'off';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const onTheme = (event: Event) => {
      const next = (event as CustomEvent)?.detail?.theme;
      if (typeof next === 'string') setTheme(next);
    };
    const onAmbient = (event: Event) => {
      const enabled = (event as CustomEvent)?.detail?.enabled;
      if (typeof enabled === 'boolean') setAmbientEnabled(enabled);
    };
    window.addEventListener('phone-life-theme-change', onTheme);
    window.addEventListener('phone-life-ambient-change', onAmbient);
    return () => {
      window.removeEventListener('phone-life-theme-change', onTheme);
      window.removeEventListener('phone-life-ambient-change', onAmbient);
    };
  }, []);

  const isPetMode =
    typeof window !== 'undefined' &&
    (window.location.pathname === '/pet' ||
      new URLSearchParams(window.location.search).get('mode') === 'pet');

  if (isPetMode) {
    return <PetOverlay rpc={rpc} />;
  }

  return (
    <>
      <AmbientCanvas theme={theme} tod={currentTod()} enabled={ambientEnabled} />
      <PhoneLife rpc={rpc} />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<AppRoot />);
