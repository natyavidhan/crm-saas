"use client";

import { useEffect, useRef } from "react";
import { EMBED_MESSAGE_SOURCE } from "@/server/forms/protocol";

/**
 * Wraps embedded content and reports its height to the parent page (embed.js resizes the
 * iframe), so the form never shows inner scrollbars.
 */
export function EmbedFrame({ slug, children }: { slug: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.parent === window) return;
    let last = 0;
    const send = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (!height || height === last) return;
      last = height;
      window.parent.postMessage({ source: EMBED_MESSAGE_SOURCE, slug, type: "resize", height }, "*");
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(el);
    window.addEventListener("load", send);
    return () => {
      observer.disconnect();
      window.removeEventListener("load", send);
    };
  }, [slug]);
  return (
    <div ref={ref} className="px-1 py-2">
      {children}
    </div>
  );
}
