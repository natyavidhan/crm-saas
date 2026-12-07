/**
 * Embedding helpers: the signed embed token rendered into /embed/[slug] (binds a submission to
 * the parent site that was verified when the iframe loaded) and the generator for
 * /api/public/forms/[slug]/embed.js. Server-only.
 */
import { signPayload, verifySignedPayload } from "@/server/security/crypto";
import { EMBED_HOST_SOURCE, EMBED_MESSAGE_SOURCE } from "@/server/forms/protocol";

export function createEmbedToken(formId: string, parentHost: string): string {
  return signPayload(`embed:${formId}:${parentHost.toLowerCase()}`);
}

/** Returns the verified parent hostname for this form, or null when absent/invalid. */
export function readEmbedToken(token: unknown, formId: string): string | null {
  const raw = Array.isArray(token) ? token[0] : token;
  if (typeof raw !== "string" || !raw || raw.length > 600) return null;
  const payload = verifySignedPayload(raw);
  if (!payload) return null;
  const prefix = `embed:${formId}:`;
  if (!payload.startsWith(prefix)) return null;
  const host = payload.slice(prefix.length);
  return host || null;
}

/** JSON literal safe to inline in a JS file (also escapes `<` and line separators). */
function js(value: string): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * Builds the embed script. It mounts an iframe into every `<div data-crm-form="slug">` (or right
 * before the script tag when there is none), passes the parent page's UTM parameters, referrer and
 * URL to the iframe, resizes it on postMessage and performs redirects in the parent window.
 */
export function buildEmbedScript(opts: { origin: string; slug: string; title: string }): string {
  return `/* ${opts.slug} – lead capture form embed */
(function () {
  "use strict";
  var ORIGIN = ${js(opts.origin.replace(/\/$/, ""))};
  var SLUG = ${js(opts.slug)};
  var TITLE = ${js(opts.title)};
  var SOURCE = ${js(EMBED_MESSAGE_SOURCE)};
  var HOST_SOURCE = ${js(EMBED_HOST_SOURCE)};
  var UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
  var STORE = "crm_form_utm";
  var w = window, d = document, script = d.currentScript, frames = [];

  function utm() {
    var out = {}, found = false;
    try {
      var q = new URLSearchParams(w.location.search);
      for (var i = 0; i < UTM.length; i++) {
        var v = q.get(UTM[i]);
        if (v) { out[UTM[i]] = v.slice(0, 200); found = true; }
      }
    } catch (e) {}
    try {
      if (found) w.sessionStorage.setItem(STORE, JSON.stringify(out));
      else {
        var saved = JSON.parse(w.sessionStorage.getItem(STORE) || "null");
        if (saved && typeof saved === "object") out = saved;
      }
    } catch (e) {}
    return out;
  }

  function source(el) {
    var p = new URLSearchParams(), u = utm();
    for (var i = 0; i < UTM.length; i++) if (typeof u[UTM[i]] === "string") p.set(UTM[i], u[UTM[i]]);
    if (d.referrer) p.set("ref", d.referrer.slice(0, 1000));
    p.set("url", w.location.href.slice(0, 1000));
    var theme = el.getAttribute("data-theme");
    if (theme === "light" || theme === "dark" || theme === "auto") p.set("theme", theme);
    return ORIGIN + "/embed/" + encodeURIComponent(SLUG) + "?" + p.toString();
  }

  function mount(el) {
    if (el.getAttribute("data-crm-form-ready")) return;
    el.setAttribute("data-crm-form-ready", "true");
    var f = d.createElement("iframe");
    f.src = source(el);
    f.title = el.getAttribute("data-title") || TITLE;
    f.setAttribute("scrolling", "no");
    f.style.cssText = "display:block;width:100%;height:480px;border:0;overflow:hidden;background:transparent;color-scheme:normal";
    el.appendChild(f);
    frames.push({ frame: f, el: el });
  }

  function init() {
    var nodes = d.querySelectorAll('[data-crm-form="' + SLUG + '"]');
    if (nodes.length) {
      for (var i = 0; i < nodes.length; i++) mount(nodes[i]);
      return;
    }
    var host = d.createElement("div");
    host.setAttribute("data-crm-form", SLUG);
    if (script && script.parentNode && script.parentNode !== d.head) script.parentNode.insertBefore(host, script);
    else if (d.body) d.body.appendChild(host);
    else return;
    mount(host);
  }

  w.addEventListener("message", function (e) {
    if (e.origin !== ORIGIN) return;
    var data = e.data;
    if (!data || data.source !== SOURCE || data.slug !== SLUG) return;
    for (var i = 0; i < frames.length; i++) {
      var item = frames[i];
      if (item.frame.contentWindow !== e.source) continue;
      if (data.type === "resize" && typeof data.height === "number" && data.height > 0) {
        item.frame.style.height = Math.ceil(Math.min(data.height, 20000)) + "px";
      } else if (data.type === "submitted") {
        try { item.el.dispatchEvent(new CustomEvent("crm-form:submitted", { bubbles: true, detail: { slug: SLUG } })); } catch (err) {}
      } else if (data.type === "redirect" && typeof data.url === "string" && /^https?:\\/\\//i.test(data.url)) {
        try { e.source.postMessage({ source: HOST_SOURCE, type: "redirect-ack" }, ORIGIN); } catch (err) {}
        w.location.href = data.url;
      }
    }
  });

  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", init);
  else init();
})();
`;
}

/** Copy-paste snippets shown on the Share & embed tab. */
export function embedSnippets(opts: { origin: string; slug: string; title: string }) {
  const origin = opts.origin.replace(/\/$/, "");
  const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return {
    publicUrl: `${origin}/f/${opts.slug}`,
    embedUrl: `${origin}/embed/${opts.slug}`,
    scriptUrl: `${origin}/api/public/forms/${opts.slug}/embed.js`,
    submitUrl: `${origin}/api/public/forms/${opts.slug}/submit`,
    definitionUrl: `${origin}/api/public/forms/${opts.slug}`,
    script: `<div data-crm-form="${opts.slug}"></div>\n<script src="${origin}/api/public/forms/${opts.slug}/embed.js" async></script>`,
    iframe: `<iframe src="${origin}/embed/${opts.slug}" title="${escapeAttr(opts.title)}" style="width:100%;max-width:640px;height:760px;border:0" loading="lazy"></iframe>`,
  };
}
