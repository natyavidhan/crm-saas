import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const styles = {
  error: "border-destructive/30 bg-destructive/5 text-destructive",
  success: "border-success/30 bg-success/5 text-success",
  info: "border-info/30 bg-info/5 text-foreground",
} as const;

const icons = { error: CircleAlertIcon, success: CircleCheckIcon, info: InfoIcon } as const;

export function FormMessage({
  type = "error",
  children,
  className,
}: {
  type?: keyof typeof styles;
  children: React.ReactNode;
  className?: string;
}) {
  if (!children) return null;
  const Icon = icons[type];
  return (
    <div
      role={type === "error" ? "alert" : "status"}
      className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm", styles[type], className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function FieldErrorText({ errors }: { errors?: string[] }) {
  if (!errors?.length) return null;
  return <p className="text-xs text-destructive">{errors[0]}</p>;
}
