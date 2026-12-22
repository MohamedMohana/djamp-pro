import type { ReactNode } from 'react';
import { cn } from '../../utils';

interface CardProps {
  title?: string;
  className?: string;
  children: ReactNode;
}

export default function Card({ title, className, children }: CardProps) {
  return (
    <section className={cn('card p-5', className)}>
      {title && <h3 className="mb-3.5 text-[13px] font-semibold">{title}</h3>}
      {children}
    </section>
  );
}
