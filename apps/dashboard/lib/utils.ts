import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** The text with its first letter upper-cased. */
export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
