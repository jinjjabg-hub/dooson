// 아주 작은 주소 관리. 앱은 /app 아래에 있고, 화면 주소는 /app 뒤의 부분이다.

import { useSyncExternalStore } from "react";

const BASE = "/app";
const listeners = new Set<() => void>();

function current(): string {
  const p = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
  return p === "" ? "/" : p;
}

function emit(): void {
  for (const l of listeners) l();
}

window.addEventListener("popstate", emit);

export function useRoute(): string {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    current,
  );
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const url = `${BASE}${to === "/" ? "/" : to}`;
  if (url === location.pathname + location.search) return;
  if (opts.replace) history.replaceState(history.state, "", url);
  else history.pushState(null, "", url);
  emit();
  window.scrollTo(0, 0);
}

/** 주소의 ?이름=값 */
export function queryParam(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

export function clearQuery(): void {
  history.replaceState(history.state, "", location.pathname);
}
