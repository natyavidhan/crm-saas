/** Embedded forms render inside an iframe on customer websites: no chrome, transparent page. */
export default function EmbedLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <style>{"html,body{background:transparent!important}"}</style>
      {children}
    </>
  );
}
