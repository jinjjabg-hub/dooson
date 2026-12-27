// 이 기기에서 새 예약 알림 받기(웹 푸시). 아이폰은 홈 화면에 추가한 앱에서만 된다.

import { api } from "./api.ts";

export type PushState = "unsupported" | "needs-install" | "denied" | "on" | "off";

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

export async function pushState(): Promise<PushState> {
  if (isIos() && !isStandalone()) return "needs-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration("/app/");
  if (!reg) return "unsupported";
  const sub = await reg.pushManager.getSubscription();
  return sub ? "on" : "off";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("알림을 허용해야 받을 수 있어요. 휴대폰 설정에서 이 앱의 알림을 켜 주세요.");
  const { key } = await api<{ key: string | null }>("/push/key");
  if (!key) throw new Error("서버에서 알림을 아직 켜지 않았어요.");
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api("/push/subscribe", { body: { endpoint: json.endpoint, keys: json.keys } });
}

async function currentSub(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/app/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** 이 기기의 알림 주소. 비밀번호를 바꿀 때 이 기기의 알림만 남기려고 쓴다. */
export async function pushEndpoint(): Promise<string | undefined> {
  return (await currentSub().catch(() => null))?.endpoint;
}

/** 다시 로그인했을 때: 이 기기에서 켜 둔 알림을 서버에 다시 알린다(비밀번호를 바꾸면 서버에서는 지워진다). */
export async function resumePush(): Promise<void> {
  const sub = await currentSub();
  if (!sub) return;
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api("/push/subscribe", { body: { endpoint: json.endpoint, keys: json.keys } });
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration("/app/");
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api("/push/unsubscribe", { body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}
