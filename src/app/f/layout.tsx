/** Public hosted forms live outside the authenticated app shell. */
export default function PublicFormsLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-svh bg-muted/40">{children}</div>;
}
