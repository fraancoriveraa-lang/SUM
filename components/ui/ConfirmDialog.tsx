'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'neutral';
  confirmDisabled?: boolean;
  loading?: boolean;
  showConfirmButton?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
};

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'danger',
  confirmDisabled = false,
  loading = false,
  showConfirmButton = true,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !loading) {
        onClose();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, loading, onClose]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  const confirmClasses =
    tone === 'danger'
      ? 'bg-red-600 text-white hover:bg-red-500'
      : tone === 'warning'
        ? 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
        : 'bg-zinc-100 text-zinc-950 hover:bg-white';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-sm rounded-2xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl">
        <h3
          id="confirm-dialog-title"
          className="text-base font-semibold text-zinc-100"
        >
          {title}
        </h3>

        <div className="mt-2 text-sm leading-relaxed text-zinc-300">
          {description}
        </div>

        {children && <div className="mt-4">{children}</div>}

        <div className="mt-5 flex gap-2.5">
          {showConfirmButton && onConfirm ? (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={onClose}
                className="flex-1 rounded-xl border border-zinc-700 px-3.5 py-2.5 text-sm font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={confirmDisabled || loading}
                onClick={onConfirm}
                className={`flex-1 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${confirmClasses}`}
              >
                {loading ? 'Procesando...' : confirmLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={onClose}
              className="w-full rounded-xl bg-zinc-100 px-3.5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
            >
              {cancelLabel}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
