import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

interface ConfirmRequest {
  message: string;
  resolve: (confirmed: boolean) => void;
}

let enqueueConfirm: ((message: string) => Promise<boolean>) | null = null;

/**
 * Use an in-app modal instead of native window.confirm() to avoid Windows Electron
 * frameless-window focus loss that breaks keyboard input in text fields.
 */
export function requestConfirm(message: string): Promise<boolean> {
  if (enqueueConfirm) return enqueueConfirm(message);
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return Promise.resolve(window.confirm(message));
  }
  return Promise.resolve(true);
}

export function ConfirmDialogHost() {
  const [queue, setQueue] = useState<ConfirmRequest[]>([]);
  const active = queue[0] ?? null;

  useEffect(() => {
    const push = (message: string) =>
      new Promise<boolean>((resolve) => {
        setQueue((prev) => [...prev, { message, resolve }]);
      });
    enqueueConfirm = push;
    return () => {
      if (enqueueConfirm === push) enqueueConfirm = null;
      setQueue((prev) => {
        for (const item of prev) item.resolve(false);
        return [];
      });
    };
  }, []);

  const settle = (confirmed: boolean) => {
    setQueue((prev) => {
      const [head, ...rest] = prev;
      head?.resolve(confirmed);
      return rest;
    });
  };

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        settle(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active]);

  if (!active) return null;

  return (
    <div
      className="cmd-backdrop close-backdrop confirm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="操作确认"
      onClick={() => settle(false)}
    >
      <div className="close-modal confirm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="close-modal-head">
          <div>
            <h3>请确认</h3>
            <p className="confirm-message">{active.message}</p>
          </div>
          <button
            type="button"
            className="cmd-close"
            aria-label="取消"
            onClick={() => settle(false)}
          >
            <X size={15} />
          </button>
        </div>
        <div className="confirm-modal-actions">
          <button type="button" className="ghost-btn" onClick={() => settle(false)}>
            取消
          </button>
          <button type="button" className="primary" autoFocus onClick={() => settle(true)}>
            确认
          </button>
        </div>
      </div>
    </div>
  );
}
