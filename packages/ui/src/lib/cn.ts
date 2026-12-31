import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Joins class names. Falsy inputs are dropped, and where two Tailwind classes
 * set the same property the later one stays, so a caller's `className` can
 * override what a component sets itself.
 */
export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs));
}
