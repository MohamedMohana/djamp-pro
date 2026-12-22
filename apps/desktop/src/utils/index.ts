import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { CommandResult } from '../types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  const raw = String(error ?? '').trim();
  if (!raw) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string' && parsed.trim()) {
      return parsed;
    }
    if (parsed && typeof parsed === 'object') {
      const detail = (parsed as { detail?: unknown }).detail;
      if (typeof detail === 'string' && detail.trim()) {
        return detail;
      }
    }
  } catch {
    // Keep raw string fallback below.
  }

  return raw;
}

/** Everything a failed command said, errors first. */
export function commandDetails({ error, output }: CommandResult): string {
  return [error, output].filter(Boolean).join('\n').trim();
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Copies text; resolves with whether it worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error('Failed to copy to the clipboard:', error);
    return false;
  }
}

/** What is left of the edits once `saved` is stored: values that changed again since then. */
export function withoutSaved<T extends object>(edits: T, saved: Partial<T>): T {
  return Object.fromEntries(
    Object.entries(edits).filter(([key, value]) => saved[key as keyof T] !== value),
  ) as T;
}
