import type { ReactNode } from 'react';
import { cn } from '../../utils';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad';

export default function Pill({ tone, className, children }: { tone: Tone; className?: string; children: ReactNode }) {
  return <span className={cn('pill', `pill-${tone}`, className)}>{children}</span>;
}
