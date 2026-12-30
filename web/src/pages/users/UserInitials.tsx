import { cn } from '@/lib/utils';

const TONES = [
  'bg-primary/12 text-brand-ink',
  'bg-warn/12 text-warn',
  'bg-info/12 text-info',
  'bg-ok/12 text-ok',
  'bg-elevated text-mute',
];

export function UserInitials({ label }: { label: string }) {
  const initials = label
    .trim()
    .split(/\s+/u, 2)
    .map((part) => Array.from(part)[0])
    .join('')
    .toUpperCase();
  const tone = TONES[(initials.codePointAt(0) ?? 0) % TONES.length];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-8 shrink-0 place-items-center rounded-pill text-micro font-semibold md:size-9 md:text-label',
        tone,
      )}
    >
      {initials}
    </span>
  );
}
