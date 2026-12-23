// 말로 입력: 브라우저의 음성 인식(Web Speech API)을 쓴다.
// 크롬·삼성 인터넷·사파리에서 된다. 안 되는 곳에서는 키보드의 마이크 버튼으로 받아 적는다.
// start()는 반드시 버튼을 누른 그 순간(사용자 동작 안)에 불러야 브라우저가 마이크를 열어 준다.

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return recognitionClass() !== null;
}

export type DictationState = "listening" | "done" | "error";

const ERROR_TEXT: Record<string, string> = {
  "not-allowed": "마이크를 쓸 수 없어요. 브라우저 설정에서 마이크를 허용하거나, 키보드의 마이크 버튼으로 말해 주세요.",
  "service-not-allowed": "이 브라우저에서는 바로 받아 적기가 안 돼요. 키보드의 마이크 버튼으로 말해 주세요.",
  "audio-capture": "마이크를 찾지 못했어요. 키보드의 마이크 버튼으로 말해 주세요.",
  network: "인터넷이 불안해서 받아 적지 못했어요. 다시 말하거나 적어 주세요.",
  "language-not-supported": "한국어 받아 적기가 안 되는 브라우저예요. 키보드의 마이크 버튼으로 말해 주세요.",
};

/** 받아 적기. 말을 멈추고 잠깐(1.6초) 조용하면 저절로 끝난다. 이어서 말하면 앞 글에 붙인다. */
export class Dictation {
  text = "";
  interim = "";
  /** start() 전에는 done */
  state: DictationState = "done";
  error: string | null = null;
  private base = "";
  private rec: Recognition | null = null;
  private listeners = new Set<() => void>();
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private capTimer: ReturnType<typeof setTimeout> | null = null;

  static SILENCE_MS = 1600;
  static NOTHING_MS = 8000;
  static MAX_MS = 40000;

  /** 지원하지 않으면 null */
  static create(): Dictation | null {
    return speechSupported() ? new Dictation() : null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private clearTimers(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    if (this.capTimer) clearTimeout(this.capTimer);
    this.silenceTimer = null;
    this.capTimer = null;
  }

  private waitSilence(ms: number): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.stop(), ms);
  }

  /** 버튼을 누른 순간에 부른다. 이미 적은 글이 있으면 뒤에 이어 붙인다. */
  start(): void {
    const Cls = recognitionClass();
    if (!Cls) return;
    this.cancel();
    const rec = new Cls();
    rec.lang = "ko-KR";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.base = this.text;
    this.interim = "";
    this.error = null;
    this.state = "listening";
    rec.onresult = (e) => {
      // 안드로이드 크롬은 앞에서 들은 말을 다음 결과에 또 넣어 보내는 일이 있어 겹친 부분은 한 번만 쓴다.
      let heard = "";
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const t = r[0].transcript.trim();
        if (!t) continue;
        if (r.isFinal) heard = heard && !t.startsWith(heard) ? `${heard} ${t}` : t;
        else interim = interim && !t.startsWith(interim) ? `${interim} ${t}` : t;
      }
      if (heard && interim.startsWith(heard)) interim = interim.slice(heard.length).trim();
      this.text = [this.base, heard].filter(Boolean).join(" ");
      this.interim = interim;
      this.waitSilence(Dictation.SILENCE_MS);
      this.emit();
    };
    rec.onerror = (e) => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      this.error = ERROR_TEXT[e.error] ?? "받아 적지 못했어요. 다시 말하거나 적어 주세요.";
      this.state = "error";
      this.emit();
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.clearTimers();
      if (this.interim) this.text = [this.text, this.interim].filter(Boolean).join(" ");
      this.interim = "";
      if (this.state !== "error") this.state = "done";
      this.rec = null;
      this.emit();
    };
    this.rec = rec;
    try {
      rec.start();
      this.waitSilence(Dictation.NOTHING_MS);
      this.capTimer = setTimeout(() => this.stop(), Dictation.MAX_MS);
    } catch {
      this.error = ERROR_TEXT["service-not-allowed"];
      this.state = "error";
      this.rec = null;
    }
    this.emit();
  }

  /** 다 말했어요: 지금까지 들은 것으로 끝낸다. */
  stop(): void {
    this.rec?.stop();
  }

  /** 듣기를 그만두고 들은 것도 버리지 않는다(창을 닫을 때). */
  cancel(): void {
    this.clearTimers();
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.onend = null;
      rec.abort();
    }
    if (this.state === "listening") {
      this.state = "done";
      this.interim = "";
      this.emit();
    }
  }

  setText(text: string): void {
    this.text = text;
    this.emit();
  }
}
