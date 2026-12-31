import { LoaderCircle } from "lucide-react";
import { cn } from "../../../lib/cn";

/**
 * The spinner inside a button, a list or a panel that is waiting.
 *
 * It takes the colour of the text around it, so it stands out on every
 * variant of a button, and turns with Tailwind's own `animate-spin`, which any
 * repository this file is copied into has. The size is the caller's
 * (`className`), 20px otherwise. Whoever waits is told in words by the
 * surface (`aria-busy`, a label), so the drawing itself is hidden from a
 * screen reader.
 */
export function LoadingSpinner({ className }: { className?: string }) {
  return (
    <LoaderCircle
      aria-hidden="true"
      className={cn("loading-spinner h-5 w-5 animate-spin", className)}
    />
  );
}
