import { cn } from '../utils';

interface ProjectAvatarProps {
  name: string;
  size?: 'sm' | 'md';
}

/** White letters reach at least 4.8:1 on each of these. */
const COLORS = ['#2f6de0', '#5a55d6', '#8346cf', '#b83a86', '#c53a3a', '#ad5207', '#0c7580', '#1a7a48'];

/** FNV-1a, with the high bits folded in: spreads similar names over the colours. */
function hashName(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0;
  }
  return (hash ^ (hash >>> 16)) >>> 0;
}

function initials(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) {
    return 'DJ';
  }
  const letters = words.length === 1 ? [...words[0]].slice(0, 2) : [[...words[0]][0], [...words[1]][0]];
  return letters.join('').toUpperCase();
}

/** A coloured tile that makes a project easy to spot. The name always stands next to it. */
export default function ProjectAvatar({ name, size = 'sm' }: ProjectAvatarProps) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center font-semibold text-white',
        size === 'md' ? 'h-11 w-11 rounded-[11px] text-[15px]' : 'h-8 w-8 rounded-lg text-[11.5px]',
      )}
      style={{ backgroundColor: COLORS[hashName(name) % COLORS.length] }}
    >
      {initials(name)}
    </span>
  );
}
