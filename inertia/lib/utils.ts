import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

// Joins class names, a later utility winning over an earlier one (docs/08 §12).
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
