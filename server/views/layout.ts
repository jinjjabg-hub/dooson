// 샵 고객이 보는 웹 페이지의 틀. 앱 설치·가입 없이, 자바스크립트 없이도 동작한다.
// 시간과 가격은 글자로 적어 두어 AI 비서나 검색 엔진도 읽을 수 있게 한다.

import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const CSS = `
:root{--bg:#faf7f4;--card:#fff;--ink:#1c1917;--sub:#57534e;--mute:#a8a29e;--line:#e7e5e4;--accent:#9a3412;--accent-weak:#fff4ec;--err:#b91c1c}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",system-ui,sans-serif;word-break:keep-all;overflow-wrap:anywhere}
.wrap{max-width:560px;margin:0 auto;padding:24px 16px 56px}
h1{font-size:24px;line-height:1.3;margin:4px 0 6px;letter-spacing:-.01em}
h2{font-size:17px;margin:32px 0 12px}
p{margin:0 0 8px}
a{color:var(--accent)}
.sub{color:var(--sub);font-size:14px}
.eyebrow{color:var(--accent);font-size:13px;font-weight:700;letter-spacing:.02em}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px}
.list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.item{display:flex;justify-content:space-between;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px;color:inherit;text-decoration:none;min-height:60px}
a.item:hover{border-color:var(--accent)}
a.item:active{background:var(--accent-weak)}
.item strong{display:block;font-size:16px}
.price{font-weight:700;white-space:nowrap}
.btn{display:flex;align-items:center;justify-content:center;min-height:52px;padding:0 18px;border-radius:14px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:700;text-decoration:none;cursor:pointer;width:100%}
.btn.ghost{background:transparent;color:var(--accent)}
.btn+.btn{margin-top:10px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}
.chip{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:52px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:inherit;text-decoration:none;font-weight:600;font-size:15px;line-height:1.3}
.chip small{font-weight:400;color:var(--sub);font-size:12px}
a.chip:hover{border-color:var(--accent)}
.chip.on{background:var(--accent);border-color:var(--accent);color:#fff}
.chip.on small{color:#fde9dc}
.chip.off{color:var(--mute);border-style:dashed}
.chip.off small{color:var(--mute)}
.cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.cal .wd{text-align:center;font-size:12px;color:var(--sub);padding:2px 0 4px}
.cal .wd.sun{color:#be123c}
.cal .d{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:52px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:inherit;text-decoration:none;font-weight:600;font-size:16px;font-variant-numeric:tabular-nums;line-height:1.2}
.cal .d small{display:block;min-height:13px;font-size:10px;font-weight:500;color:var(--accent);line-height:1.3}
.cal a.d:hover{border-color:var(--accent)}
.cal .d.off{border-color:transparent;background:transparent;color:var(--mute);font-weight:400}
.cal .d.off small{color:var(--mute)}
.cal .d.on{background:var(--accent);border-color:var(--accent);color:#fff}
.cal .d.on small{color:#fde9dc}
.hours{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:0}
.hours dt{color:var(--sub)}
.hours dd{margin:0}
label{display:block;font-weight:700;margin:18px 0 6px}
.hint{font-weight:400;color:var(--sub);font-size:13px}
input[type=text],input[type=tel],textarea{width:100%;font:inherit;padding:13px 14px;border:1px solid #d6d3d1;border-radius:12px;background:#fff;color:inherit}
textarea{min-height:96px;resize:vertical}
input:focus-visible,textarea:focus-visible,.btn:focus-visible,a:focus-visible{outline:3px solid #fdba74;outline-offset:2px}
.check{display:flex;gap:10px;align-items:flex-start;font-weight:400;margin-top:20px}
.check input{width:22px;height:22px;margin:2px 0 0;flex:none;accent-color:var(--accent)}
.notice{background:var(--accent-weak);border-radius:14px;padding:12px 14px;white-space:pre-line}
.error{background:#fef2f2;color:var(--err);border:1px solid #fecaca;border-radius:14px;padding:12px 14px;margin:16px 0}
.summary{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:0}
.summary dt{color:var(--sub)}
.summary dd{margin:0;font-weight:600}
.status{font-size:20px;font-weight:800;margin:4px 0 8px}
.steps{display:flex;gap:6px;margin:0 0 12px;padding:0;list-style:none;font-size:13px;color:var(--mute)}
.steps li.on{color:var(--accent);font-weight:700}
.back{display:inline-block;margin-bottom:8px;font-size:14px;text-decoration:none}
footer{margin-top:40px;padding-top:16px;border-top:1px solid var(--line);color:var(--sub);font-size:13px;display:grid;gap:8px}
.hp{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}
.daygroup{margin:18px 0 8px;color:var(--sub);font-size:14px;font-weight:700}
`;

export interface LayoutOpts {
  title: string;
  description?: string;
  jsonLd?: object;
  noindex?: boolean;
}

/** JSON-LD를 script 안에 넣을 때 '</script>'로 끊기지 않게 한다. */
function jsonLdScript(data: object): string {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

export function layout(opts: LayoutOpts, body: Html): Html {
  return html`<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${opts.title}</title>
    ${opts.description ? html`<meta name="description" content="${opts.description}" />` : ""}
    ${opts.noindex ? html`<meta name="robots" content="noindex" />` : ""}
    <meta name="theme-color" content="#faf7f4" />
    <meta name="format-detection" content="telephone=no" />
    <style>${raw(CSS)}</style>
    ${opts.jsonLd ? raw(jsonLdScript(opts.jsonLd)) : ""}
  </head>
  <body>
    <main class="wrap">${body}</main>
  </body>
</html>`;
}

export function errorPage(title: string, message: string, back?: { href: string; label: string }): Html {
  return layout(
    { title, noindex: true },
    html`<h1>${title}</h1>
      <p class="sub">${message}</p>
      ${back ? html`<p style="margin-top:24px"><a class="btn ghost" href="${back.href}">${back.label}</a></p>` : ""}`,
  );
}
