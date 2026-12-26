'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { GroupEvent } from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';

type EventFormModalProps = {
  open: boolean;
  groupId: string;
  initialEvent?: GroupEvent | null;
  onSaved: (event: GroupEvent) => Promise<void>;
  onClose: () => void;
};

export function EventFormModal({
  open,
  groupId,
  initialEvent = null,
  onSaved,
  onClose,
}: EventFormModalProps) {
  const isEditing = Boolean(initialEvent);
  const [mounted, setMounted] = useState(false);
  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setTitle(initialEvent?.title ?? '');
    setEventDate(initialEvent?.event_date ?? '');
    setError(null);

    requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
  }, [open, initialEvent]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Escribe un título para el evento.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      await ensureAnonymousSession();

      if (initialEvent) {
        const { data, error: rpcError } = await supabase.rpc(
          'update_group_event',
          {
            p_event_id: initialEvent.id,
            p_title: trimmedTitle,
            p_event_date: eventDate.trim() || null,
          }
        );
        if (rpcError) throw rpcError;
        await onSaved(data as GroupEvent);
      } else {
        const { data, error: rpcError } = await supabase.rpc(
          'create_group_event',
          {
            p_group_id: groupId,
            p_title: trimmedTitle,
            p_event_date: eventDate.trim() || null,
          }
        );
        if (rpcError) throw rpcError;
        await onSaved(data as GroupEvent);
      }
    } catch (err) {
      setError(
        getErrorMessage(
          err,
          isEditing
            ? 'No se pudo actualizar el evento.'
            : 'No se pudo crear el evento.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="event-form-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3
            id="event-form-title"
            className="font-display text-base font-bold text-text"
          >
            {isEditing ? 'Editar evento' : 'Nuevo evento'}
          </h3>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-xs font-medium text-text-muted transition hover:text-text"
          >
            Cerrar
          </button>
        </div>

        {error && (
          <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="event-title"
              className="mb-1 block text-xs text-text-muted"
            >
              Título
            </label>
            <input
              ref={titleInputRef}
              id="event-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="Ej. Asado de fin de año"
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="event-date"
                className="block text-xs text-text-muted"
              >
                Fecha (opcional)
              </label>
              {eventDate && (
                <button
                  type="button"
                  onClick={() => setEventDate('')}
                  className="text-[11px] text-text-muted hover:text-text"
                >
                  Quitar fecha
                </button>
              )}
            </div>
            <input
              id="event-date"
              type="date"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
            />
          </div>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted transition hover:text-text disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
            >
              {submitting ? 'Guardando...' : isEditing ? 'Guardar' : 'Crear'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
