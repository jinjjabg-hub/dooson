// 고객 메모 쓰기. 마이크를 누르면 말로 적는다(시술하면서 손을 쓰기 어려울 때).

import { useEffect, useReducer, useState } from "react";
import { api } from "../lib/api.ts";
import { Dictation, speechSupported } from "../lib/speech.ts";
import { useAction, useApp } from "../lib/store.tsx";
import { Icon } from "./Icon.tsx";

export function NoteComposer({ customerId, onSaved, autoFocus }: { customerId: number; onSaved?: () => void; autoFocus?: boolean }) {
  const { toast, refresh } = useApp();
  const { busy, run } = useAction();
  const [text, setText] = useState("");
  const [usedVoice, setUsedVoice] = useState(false);
  const [dict] = useState(() => (speechSupported() ? new Dictation() : null));
  const [, force] = useReducer((x: number) => x + 1, 0);

  useEffect(() => {
    if (!dict) return;
    const off = dict.subscribe(() => {
      setText([dict.text, dict.interim].filter(Boolean).join(" "));
      force();
    });
    return () => {
      off();
      dict.cancel();
    };
  }, [dict]);

  const listening = dict?.state === "listening";

  async function save() {
    const body = text.trim();
    if (!body) return;
    dict?.cancel();
    const ok = await run(() => api(`/customers/${customerId}/notes`, { body: { body, input: usedVoice ? "voice" : "text" } }));
    if (!ok) return;
    setText("");
    dict?.setText("");
    setUsedVoice(false);
    toast("메모를 남겼어요.");
    refresh();
    onSaved?.();
  }

  return (
    <div className="composer">
      <textarea
        className="textarea"
        rows={2}
        value={text}
        autoFocus={autoFocus}
        placeholder="예: C컬 11mm, 왼쪽 눈 예민해서 글루 적게"
        onChange={(e) => {
          setText(e.target.value);
          dict?.setText(e.target.value);
        }}
      />
      <div className="bar">
        {dict && (
          <button
            type="button"
            className={`btn sm mic-btn${listening ? " on" : ""}`}
            onClick={() => {
              if (listening) {
                dict.stop();
                return;
              }
              dict.setText(text.trim());
              setUsedVoice(true);
              dict.start();
            }}
          >
            <Icon name="mic" />
            {listening ? "듣는 중… 누르면 멈춰요" : "말로 적기"}
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn sm primary" disabled={!text.trim() || busy} onClick={save}>
          메모 남기기
        </button>
      </div>
    </div>
  );
}
