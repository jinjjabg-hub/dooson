// 손 안 대고 쓰기: 결과를 소리로 읽어 주기, '열면 바로 듣기'(이 기기에만 저장).

const LISTEN_KEY = "dooson.listenOnOpen";

export function listenOnOpen(): boolean {
  try {
    return localStorage.getItem(LISTEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function setListenOnOpen(on: boolean): void {
  try {
    if (on) localStorage.setItem(LISTEN_KEY, "1");
    else localStorage.removeItem(LISTEN_KEY);
  } catch {
    // 저장이 막힌 브라우저(사생활 보호 모드)에서는 이번에만 쓴다.
  }
}

/** 소리로 읽어 준다. 브라우저가 막으면 조용히 넘어간다(화면 글과 진동으로도 알려 준다). */
export function speak(text: string): void {
  try {
    navigator.vibrate?.(80);
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ko-KR";
    u.rate = 1.05;
    synth.speak(u);
  } catch {
    // 소리를 못 내도 화면에 같은 말이 보인다.
  }
}
