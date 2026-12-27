// 가운데 큰 버튼: 누르자마자 받아 적기를 시작하고, 옆에 캡처·붙여넣기·직접 넣기가 있다.
// 말을 멈추면 저절로 읽는다. 이름·날짜·시간·시술이 모두 확실하고 그 시간이 비어 있으면 바로 예약표에 넣고
// 소리로 알려 준다(누를 것 없음). 애매하면 까닭과 함께 확인 카드를 보여 준다.
// 붙여넣기·캡처는 남이 쓴 글이라 늘 확인 카드로 간다.

import { useEffect, useReducer, useRef, useState } from "react";
import type { Reservation } from "../../../shared/types.ts";
import { formatDateKo, formatTimeKo, splitDateTime } from "../../../shared/time.ts";
import { speak } from "../lib/handsfree.ts";
import { api, errorText } from "../lib/api.ts";
import { shrinkImage } from "../lib/image.ts";
import { Dictation } from "../lib/speech.ts";
import { useApp, type AppCtx } from "../lib/store.tsx";
import { BookingCard } from "./BookingCard.tsx";
import { Icon } from "./Icon.tsx";
import { Loading, Notice, Sheet } from "./ui.tsx";

type Mode = "voice" | "type" | "paste";
type Stage =
  | { kind: "input" }
  | { kind: "reading"; what: string }
  | { kind: "card"; draft: Reservation; notice?: string }
  | { kind: "booked"; reservation: Reservation; speech: string }
  | { kind: "manual" };

interface QuickBookResult {
  status: "booked" | "check";
  reservation: Reservation;
  speech: string;
  reasons: string[];
}

/** 바로 넣었다는 화면이 저절로 닫히는 시간 */
const BOOKED_CLOSE_MS = 8000;

const EXAMPLE = "김민지 내일 세 시 속눈썹 연장";

/** 가운데 버튼을 누른 그 순간에 부른다(브라우저가 마이크·키보드를 열어 주는 때). */
export function startQuickInput(app: AppCtx): void {
  const dictation = Dictation.create();
  if (dictation) {
    dictation.start();
  } else {
    // 받아 적기가 없는 브라우저: 키보드가 바로 뜨도록 지금 임시 입력칸에 초점을 준다(아이폰).
    const tmp = document.createElement("input");
    tmp.setAttribute("aria-hidden", "true");
    tmp.style.cssText = "position:fixed;opacity:0;top:0;left:0;height:1px;width:1px;font-size:16px";
    tmp.dataset.quickFocus = "1";
    document.body.appendChild(tmp);
    tmp.focus();
    setTimeout(() => tmp.remove(), 1500);
  }
  app.open((close) => <QuickInput dictation={dictation} onClose={close} />);
}

function useDictation(d: Dictation | null): Dictation | null {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => (d ? d.subscribe(force) : undefined), [d]);
  return d;
}

function QuickInput({ dictation, onClose }: { dictation: Dictation | null; onClose: () => void }) {
  const app = useApp();
  const d = useDictation(dictation);
  const [mode, setMode] = useState<Mode>(d ? "voice" : "type");
  const [stage, setStage] = useState<Stage>({ kind: "input" });
  const [text, setText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const sentFor = useRef<string | null>(null);

  useEffect(() => () => d?.cancel(), [d]);

  // 말을 멈추면 바로 읽는다.
  useEffect(() => {
    if (!d || mode !== "voice" || stage.kind !== "input") return;
    if (d.state === "done" && d.text.trim() && sentFor.current !== d.text) {
      sentFor.current = d.text;
      void read("voice", d.text);
    }
  });

  useEffect(() => {
    if (mode !== "voice" && stage.kind === "input") {
      textRef.current?.focus();
    }
  }, [mode, stage.kind]);

  async function read(source: "voice" | "paste", body: string) {
    setStage({ kind: "reading", what: body });
    try {
      if (source === "voice") {
        const res = await api<QuickBookResult>("/quick-book", { body: { text: body } });
        app.refresh();
        speak(res.speech);
        if (res.status === "booked") setStage({ kind: "booked", reservation: res.reservation, speech: res.speech });
        else setStage({ kind: "card", draft: res.reservation, notice: `바로 넣지 못했어요: ${res.reasons.join(", ")}` });
        return;
      }
      const draft = await api<Reservation>("/parse", { body: { source, text: body } });
      app.refresh();
      setStage({ kind: "card", draft });
    } catch (err) {
      app.toast(errorText(err), "error");
      setStage({ kind: "input" });
      if (source === "voice") {
        setMode("type");
        setText(body);
      }
    }
  }

  async function readImage(file: File) {
    setStage({ kind: "reading", what: "캡처를 읽는 중이에요. 10초쯤 걸려요." });
    try {
      const image = await shrinkImage(file);
      const draft = await api<Reservation>("/parse", { body: { source: "capture", image } });
      app.refresh();
      setStage({ kind: "card", draft });
    } catch (err) {
      app.toast(errorText(err), "error");
      setStage({ kind: "input" });
    }
  }

  function switchMode(next: Mode | "capture" | "manual") {
    // 다른 방법으로 바꾸면 듣던 말은 읽지 않는다.
    if (d) sentFor.current = d.text;
    d?.cancel();
    if (next === "manual") {
      setStage({ kind: "manual" });
      return;
    }
    if (next === "capture") {
      if (!app.boot.features.ai) {
        app.toast("캡처 읽기는 AI를 연결해야 쓸 수 있어요. 글을 길게 눌러 복사한 뒤 '붙여넣기'를 써 주세요.", "error");
        return;
      }
      fileRef.current?.click();
      return;
    }
    if (next === "voice" && d) {
      sentFor.current = null;
      d.setText("");
      d.start();
    }
    if (next === "type" && d?.text) setText(d.text);
    if (next === "paste") {
      setText("");
      navigator.clipboard?.readText?.().then(
        (clip) => {
          if (clip.trim()) setText(clip.trim());
        },
        () => {},
      );
    }
    setMode(next);
  }

  if (stage.kind === "card") return <BookingCard mode="confirm" reservation={stage.draft} notice={stage.notice} onClose={onClose} />;
  if (stage.kind === "booked")
    return (
      <Booked
        reservation={stage.reservation}
        speech={stage.speech}
        onClose={onClose}
        onFix={(draft) => setStage({ kind: "card", draft, notice: "예약표에서 뺐어요. 고친 뒤 확정해 주세요." })}
      />
    );
  if (stage.kind === "manual") return <BookingCard mode="new" onClose={onClose} />;

  const listening = d?.state === "listening";

  return (
    <Sheet title="예약 넣기" onClose={onClose} tall>
      <div className="quick">
        {stage.kind === "reading" ? (
          <div className="listen">
            <Loading text="읽고 있어요…" />
            <div className="heard" style={{ fontSize: 18, color: "var(--text-2)" }}>
              {stage.what}
            </div>
          </div>
        ) : mode === "voice" && d ? (
          <div className="listen">
            <button
              type="button"
              className={`listen-orb${listening ? " on" : " idle"}`}
              aria-label={listening ? "다 말했어요" : "다시 말하기"}
              onClick={() => (listening ? d.stop() : switchMode("voice"))}
            >
              <Icon name={listening ? "mic" : "refresh"} />
            </button>
            <div className={`heard${!d.text && !d.interim ? " placeholder" : ""}`} aria-live="polite">
              {d.text || d.interim ? (
                <>
                  {d.text} <span className="interim">{d.interim}</span>
                </>
              ) : listening ? (
                "듣고 있어요…"
              ) : (
                "아무 말도 못 들었어요"
              )}
            </div>
            {d.state === "error" && d.error ? (
              <div style={{ width: "100%", marginTop: 12, textAlign: "left" }}>
                <Notice kind="warn" icon="mic">
                  {d.error}
                </Notice>
                <button className="btn block" style={{ marginTop: 8 }} onClick={() => switchMode("type")}>
                  <Icon name="keyboard" /> 적어서 넣기
                </button>
              </div>
            ) : listening ? (
              <>
                <div className="listen-help">
                  이렇게 말해 보세요: <strong>{EXAMPLE}</strong>
                </div>
                {(d.text || d.interim) && (
                  <button className="btn" style={{ marginTop: 16 }} onClick={() => d.stop()}>
                    <Icon name="check" /> 다 말했어요
                  </button>
                )}
              </>
            ) : (
              <button className="btn" style={{ marginTop: 16 }} onClick={() => switchMode("voice")}>
                <Icon name="mic" /> 다시 말하기
              </button>
            )}
          </div>
        ) : (
          <div style={{ flex: 1, paddingTop: 4 }}>
            <textarea
              ref={textRef}
              className="textarea"
              rows={mode === "paste" ? 8 : 4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                mode === "paste"
                  ? "카톡·네이버 예약 문자를 길게 눌러 복사한 뒤 여기에 붙여 넣어 주세요."
                  : `예: ${EXAMPLE}\n키보드의 마이크 버튼을 눌러 말해도 돼요.`
              }
              style={{ fontSize: 18 }}
            />
            <button className="btn big primary block" style={{ marginTop: 12 }} disabled={!text.trim()} onClick={() => read(mode === "paste" ? "paste" : "voice", text.trim())}>
              읽어서 확인하기
            </button>
          </div>
        )}

        <div className="modes" style={{ marginTop: 20 }}>
          <button type="button" className="mode" aria-pressed={mode === "voice" || (mode === "type" && !d)} onClick={() => switchMode(d ? "voice" : "type")}>
            <Icon name="mic" />
            말하기
          </button>
          <button type="button" className="mode" onClick={() => switchMode("capture")}>
            <Icon name="image" />
            캡처
          </button>
          <button type="button" className="mode" aria-pressed={mode === "paste"} onClick={() => switchMode("paste")}>
            <Icon name="clipboard" />
            붙여넣기
          </button>
          <button type="button" className="mode" onClick={() => switchMode("manual")}>
            <Icon name="pencil" />
            직접 넣기
          </button>
        </div>
        {d && mode === "voice" && stage.kind === "input" && (
          <button className="link-btn" style={{ marginTop: 12, alignSelf: "center" }} onClick={() => switchMode("type")}>
            소리 내기 어려우면 키보드로 적기
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void readImage(file);
          }}
        />
      </div>
    </Sheet>
  );
}

/** 바로 넣었어요. 몇 초 뒤 저절로 닫히고, 틀렸으면 '고치기'로 되돌린다. */
function Booked({ reservation: r, speech, onClose, onFix }: { reservation: Reservation; speech: string; onClose: () => void; onFix: (draft: Reservation) => void }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(Math.round(BOOKED_CLOSE_MS / 1000));
  useEffect(() => {
    const t = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0 && !busy) onClose();
  }, [left, busy, onClose]);
  const when = r.startAt ? splitDateTime(r.startAt) : null;
  const fix = async () => {
    setBusy(true);
    try {
      const draft = await api<Reservation>(`/quick-book/${r.id}/revert`, { body: {} });
      app.refresh();
      onFix(draft);
    } catch (err) {
      app.toast(errorText(err), "error");
      setBusy(false);
    }
  };
  return (
    <Sheet
      title="예약표에 넣었어요"
      onClose={onClose}
      footer={
        <div className="btn-row">
          <button className="btn big" onClick={fix} disabled={busy}>
            <Icon name="pencil" /> 고치기
          </button>
          <button className="btn big primary" onClick={onClose} disabled={busy}>
            <Icon name="check" /> 좋아요 {left > 0 && <span className="num">({left})</span>}
          </button>
        </div>
      }
    >
      <div className="booked" role="status" aria-live="polite">
        <div className="booked-check">
          <Icon name="check" />
        </div>
        {when && (
          <div style={{ fontSize: 22, fontWeight: 700 }}>
            {formatDateKo(when.date)} {formatTimeKo(when.time)}
          </div>
        )}
        <div style={{ fontSize: 18, marginTop: 4 }}>
          {r.customerName} · {r.serviceName ?? "시술"}
        </div>
        <div className="meta" style={{ marginTop: 12 }}>
          {speech}
        </div>
      </div>
    </Sheet>
  );
}
