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
      ? 'bg-danger text-accent-text hover:brightness-110'
      : tone === 'warning'
        ? 'bg-warning text-bg hover:brightness-110'
        : 'bg-accent text-accent-text hover:brightness-110';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-bg/80 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-2xl">
        <h3
          id="confirm-dialog-title"
          className="font-display text-base font-bold text-text"
        >
          {title}
        </h3>

        <div className="mt-2 text-sm leading-relaxed text-text-muted">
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
                className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text transition hover:border-text-muted/50 disabled:opacity-50"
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
              className="w-full rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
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
