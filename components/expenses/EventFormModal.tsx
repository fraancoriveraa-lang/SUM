'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { GroupEvent, Member } from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type EventFormModalProps = {
  open: boolean;
  groupId: string;
  activeMembers?: Member[];
  initialEvent?: GroupEvent | null;
  onSaved: (event: GroupEvent) => Promise<void>;
  onClose: () => void;
};

export function EventFormModal({
  open,
  groupId,
  activeMembers = [],
  initialEvent = null,
  onSaved,
  onClose,
}: EventFormModalProps) {
  const isEditing = Boolean(initialEvent);
  const [mounted, setMounted] = useState(false);
  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [attendeesMode, setAttendeesMode] = useState<'all' | 'custom'>('all');
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const orderedActiveMembers = useMemo(
    () =>
      [...activeMembers].sort(
        (a, b) =>
          a.display_name
            .toLowerCase()
            .localeCompare(b.display_name.toLowerCase()) ||
          a.display_name.localeCompare(b.display_name)
      ),
    [activeMembers]
  );

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setTitle(initialEvent?.title ?? '');
    setEventDate(initialEvent?.event_date ?? '');
    setEndDate(initialEvent?.end_date ?? '');

    const allActiveIds = orderedActiveMembers.map((m) => m.id);
    const savedIds = initialEvent?.participant_member_ids ?? null;
    if (savedIds && savedIds.length > 0 && allActiveIds.length > 0) {
      const activeSet = new Set(allActiveIds);
      const validSaved = savedIds.filter((id) => activeSet.has(id));
      if (validSaved.length > 0 && validSaved.length < allActiveIds.length) {
        setAttendeesMode('custom');
        setSelectedMemberIds(validSaved);
      } else {
        setAttendeesMode('all');
        setSelectedMemberIds(allActiveIds);
      }
    } else {
      setAttendeesMode('all');
      setSelectedMemberIds(allActiveIds);
    }

    setError(null);

    requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
  }, [open, initialEvent, orderedActiveMembers]);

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

  function handleStartDateChange(nextStart: string) {
    setEventDate(nextStart);
    if (!nextStart) {
      setEndDate('');
      return;
    }
    if (endDate && nextStart > endDate) {
      setEndDate('');
    }
  }

  function handleSwitchAttendeesMode(nextMode: 'all' | 'custom') {
    setError(null);
    if (nextMode === 'custom' && attendeesMode === 'all') {
      setSelectedMemberIds(orderedActiveMembers.map((m) => m.id));
    }
    setAttendeesMode(nextMode);
  }

  function handleToggleAttendee(memberId: string) {
    setError(null);
    setSelectedMemberIds((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId]
    );
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Escribe un título para el evento.');
      return;
    }

    const startVal = eventDate.trim() || null;
    const endVal = endDate.trim() || null;

    if (endVal && !startVal) {
      setError('Indica la fecha de inicio antes de elegir la fecha de fin.');
      return;
    }
    if (endVal && startVal && endVal < startVal) {
      setError('La fecha de fin no puede ser anterior al inicio.');
      return;
    }

    let participantsPayload: string[] | null = null;
    if (attendeesMode === 'custom' && orderedActiveMembers.length > 0) {
      const activeIdSet = new Set(orderedActiveMembers.map((m) => m.id));
      const cleanSelected = selectedMemberIds.filter((id) =>
        activeIdSet.has(id)
      );
      if (cleanSelected.length === 0) {
        setError('Elegí al menos un asistente.');
        return;
      }
      // Si quedaron todos marcados, guardar null (= todos)
      participantsPayload =
        cleanSelected.length >= orderedActiveMembers.length
          ? null
          : cleanSelected;
    }

    try {
      setSubmitting(true);
      setError(null);

      await ensureAnonymousSession();

      if (initialEvent) {
        const payload: Record<string, unknown> = {
          p_event_id: initialEvent.id,
          p_title: trimmedTitle,
          p_event_date: startVal,
        };
        if (endVal !== null || initialEvent.end_date !== null) {
          payload.p_end_date = endVal;
        }
        if (
          participantsPayload !== null ||
          initialEvent.participant_member_ids !== null
        ) {
          payload.p_participant_member_ids = participantsPayload;
        }
        const { data, error: rpcError } = await supabase.rpc(
          'update_group_event',
          payload
        );
        if (rpcError) throw rpcError;
        const saved = data as GroupEvent;
        await onSaved({
          ...saved,
          end_date: saved.end_date ?? null,
          participant_member_ids: Array.isArray(saved.participant_member_ids)
            ? saved.participant_member_ids
            : null,
        });
      } else {
        const payload: Record<string, unknown> = {
          p_group_id: groupId,
          p_title: trimmedTitle,
          p_event_date: startVal,
        };
        if (endVal !== null) {
          payload.p_end_date = endVal;
        }
        if (participantsPayload !== null) {
          payload.p_participant_member_ids = participantsPayload;
        }
        const { data, error: rpcError } = await supabase.rpc(
          'create_group_event',
          payload
        );
        if (rpcError) throw rpcError;
        const saved = data as GroupEvent;
        await onSaved({
          ...saved,
          end_date: saved.end_date ?? null,
          participant_member_ids: Array.isArray(saved.participant_member_ids)
            ? saved.participant_member_ids
            : null,
        });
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

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label
                  htmlFor="event-date"
                  className="block text-xs text-text-muted"
                >
                  Inicio
                </label>
                {eventDate && (
                  <button
                    type="button"
                    onClick={() => handleStartDateChange('')}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    Quitar
                  </button>
                )}
              </div>
              <input
                id="event-date"
                type="date"
                value={eventDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2.5 text-xs text-text focus:border-accent-bright focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label
                  htmlFor="event-end-date"
                  className="block text-xs text-text-muted"
                >
                  Fin
                </label>
                {endDate && (
                  <button
                    type="button"
                    onClick={() => setEndDate('')}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    Quitar
                  </button>
                )}
              </div>
              <input
                id="event-end-date"
                type="date"
                min={eventDate || undefined}
                disabled={!eventDate}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2.5 text-xs text-text focus:border-accent-bright focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              />
            </div>
          </div>

          {orderedActiveMembers.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-text-muted">Quiénes van</span>
                <div
                  role="tablist"
                  aria-label="Quiénes van al evento"
                  className="inline-flex rounded-lg border border-border bg-bg/70 p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={attendeesMode === 'all'}
                    onClick={() => handleSwitchAttendeesMode('all')}
                    className={`rounded-md px-2.5 py-1 font-semibold transition ${
                      attendeesMode === 'all'
                        ? 'bg-surface-elevated text-text'
                        : 'text-text-muted hover:text-text'
                    }`}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={attendeesMode === 'custom'}
                    onClick={() => handleSwitchAttendeesMode('custom')}
                    className={`rounded-md px-2.5 py-1 font-semibold transition ${
                      attendeesMode === 'custom'
                        ? 'bg-surface-elevated text-text'
                        : 'text-text-muted hover:text-text'
                    }`}
                  >
                    Elegir
                  </button>
                </div>
              </div>

              {attendeesMode === 'custom' && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    {orderedActiveMembers.map((member) => {
                      const checked = selectedMemberIds.includes(member.id);
                      return (
                        <button
                          key={member.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => handleToggleAttendee(member.id)}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                            checked
                              ? 'border-accent-bright/70 bg-surface-elevated text-text'
                              : 'border-border/70 bg-bg/40 text-text-muted opacity-65 hover:opacity-100'
                          }`}
                        >
                          <MemberAvatar
                            name={member.display_name}
                            seed={member.id}
                            size="xs"
                            claimed={member.user_id !== null}
                          />
                          <span className="max-w-28 truncate">
                            {member.display_name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] tabular-nums text-text-muted">
                    {selectedMemberIds.length} de {orderedActiveMembers.length}{' '}
                    seleccionados
                  </p>
                </div>
              )}
            </div>
          )}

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
