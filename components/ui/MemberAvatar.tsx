'use client';

type AvatarTone = {
  bg: string;
  fg: string;
  border: string;
};

// Paleta curada de 8 tonos apagados para miembros activos vinculados
const AVATAR_TONES: readonly AvatarTone[] = [
  { bg: '#4E2D24', fg: '#F1B3A1', border: '#6A3E31' }, // terracota
  { bg: '#4C391D', fg: '#F2C97D', border: '#694F28' }, // ocre
  { bg: '#253D31', fg: '#9FD9B8', border: '#335544' }, // salvia
  { bg: '#243447', fg: '#A3C4E8', border: '#334963' }, // azul pizarra
  { bg: '#3E2A42', fg: '#D8B3DF', border: '#563A5C' }, // ciruela suave
  { bg: '#393B22', fg: '#D2D68D', border: '#505330' }, // oliva
  { bg: '#4A312B', fg: '#E6B7A8', border: '#66443C' }, // arcilla
  { bg: '#243B3B', fg: '#9ED2D0', border: '#325252' }, // verde grisáceo
];

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function getAvatarTone(seed: string): AvatarTone {
  return AVATAR_TONES[hashSeed(seed || 'sum') % AVATAR_TONES.length];
}

type MemberAvatarProps = {
  name: string;
  seed?: string;
  size?: 'xs' | 'sm' | 'md';
  claimed?: boolean;
  dashed?: boolean;
};

const SIZE_CLASSES: Record<NonNullable<MemberAvatarProps['size']>, string> = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-xs',
};

export function MemberAvatar({
  name,
  seed,
  size = 'md',
  claimed = true,
  dashed = false,
}: MemberAvatarProps) {
  const initials = getInitials(name);

  if (!claimed) {
    return (
      <span
        aria-hidden="true"
        style={{
          backgroundColor: '#0F0D0D',
          color: 'var(--text-muted)',
          border:
            '1.5px dashed color-mix(in oklab, var(--text-muted) 65%, transparent)',
        }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold tracking-tight select-none ${SIZE_CLASSES[size]}`}
      >
        {initials}
      </span>
    );
  }

  const tone = getAvatarTone(seed ?? name);

  return (
    <span
      aria-hidden="true"
      style={{
        backgroundColor: tone.bg,
        color: tone.fg,
        borderColor: tone.border,
      }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border font-display font-bold tracking-tight select-none ${
        dashed ? 'border-dashed opacity-80' : ''
      } ${SIZE_CLASSES[size]}`}
    >
      {initials}
    </span>
  );
}
