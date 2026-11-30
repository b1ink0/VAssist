import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cn } from "../../utils/cn";

export const ToolbarSurface = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<"div">
>(function ToolbarSurface({ className, ...props }, ref) {
  return (
    <div
      ref={ref}
      {...props}
      data-ai-toolbar="true"
      data-testid="ai-toolbar"
      data-electron-interactive="true"
      className={cn(
        "glass-container flex w-fit max-w-full items-center gap-0.5 rounded-full border p-1 shadow-[0_4px_20px_rgba(0,0,0,0.25)] backdrop-blur-xl",
        className,
      )}
    />
  );
});
