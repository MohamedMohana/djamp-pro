import { Database, Search, Sparkles, Zap } from 'lucide-react';
import type { LocalService } from '../../types';
import { cn } from '../../utils';

const ICONS = { database: Database, cache: Zap, vector: Sparkles, search: Search };
/** White reaches at least 4.8:1 on each of these. */
const COLORS = { database: '#2f6de0', cache: '#c53a3a', vector: '#8346cf', search: '#0c7580' };

interface ServiceTileProps {
  kind: LocalService['kind'];
  /** Without colour, for a service that is not installed. */
  muted?: boolean;
  size?: 'sm' | 'md';
}

/** A tile that tells the kinds of services apart. The name always stands next to it. */
export default function ServiceTile({ kind, muted = false, size = 'sm' }: ServiceTileProps) {
  const Icon = ICONS[kind];
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center',
        size === 'md' ? 'h-11 w-11 rounded-[11px]' : 'h-8 w-8 rounded-lg',
        muted ? 'bg-[var(--fill-strong)] text-[var(--text-2)]' : 'text-white',
      )}
      style={muted ? undefined : { backgroundColor: COLORS[kind] }}
    >
      <Icon size={size === 'md' ? 21 : 16} strokeWidth={1.75} />
    </span>
  );
}
