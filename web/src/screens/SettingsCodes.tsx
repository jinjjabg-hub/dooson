// 가입 코드: 운영자가 가맹점과 다른 업체를 초대한다. 업체마다 코드를 따로 준다.

import { useState } from "react";
import type { SignupCode, SignupCodeOverview } from "../../../shared/types.ts";
import { formatShortDateKo } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { Icon } from "../components/Icon.tsx";
import { ConfirmSheet, ErrorBox, Field, Group, Loading, Seg, Sheet } from "../components/ui.tsx";

const STATUS: Record<SignupCode["status"], { label: string; badge: string }> = {
  open: { label: "쓸 수 있음", badge: "ok" },
  used: { label: "다 씀", badge: "" },
  expired: { label: "기한 지남", badge: "" },
  stopped: { label: "멈춤", badge: "" },
};

const USES = [1, 3, 5, 10, 20, 50];

export function SignupCodes() {
  const app = useApp();
  const { data, error, reload } = useData<SignupCodeOverview>("/signup-codes");
  const { busy, run } = useAction();

  const share = async (c: SignupCode) => {
    const text = `두손 예약 앱 가입 링크예요. 눌러서 샵을 만들어 주세요.\n가입 코드: ${c.code}`;
    if (navigator.share) {
      await navigator.share({ title: "두손 가입", text, url: c.url }).catch(() => {});
      return;
    }
    await copy(`${text}\n${c.url}`);
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      app.toast("복사했어요. 카톡이나 문자에 붙여 넣으세요.");
    } catch {
      app.toast("복사하지 못했어요. 코드를 직접 알려 주세요.", "error");
    }
  };
  const stop = (c: SignupCode) =>
    app.open((close) => (
      <ConfirmSheet
        title="이 코드를 멈출까요?"
        body="더는 이 코드로 가입할 수 없어요. 이미 가입한 샵은 그대로 써요."
        confirmLabel="멈추기"
        danger
        onClose={close}
        onConfirm={async () => {
          const ok = await run(() => api(`/signup-codes/${c.id}/stop`, { body: {} }));
          close();
          if (!ok) return;
          reload();
          app.toast("코드를 멈췄어요.");
        }}
      />
    ));

  return (
    <>
      <div className="hint" style={{ margin: "0 4px 12px", fontSize: 14, color: "var(--text-3)" }}>
        코드를 받은 업체만 새 샵을 만들 수 있어요. 업체마다 따로 만들면 누가 가입했는지 알 수 있어요. 예약과 고객은 샵끼리 서로 보이지 않아요.
      </div>
      {error && <ErrorBox text={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <button className="btn big primary block" onClick={() => app.open((close) => <NewCode brands={data.brands} onClose={close} onSaved={reload} />)}>
            <Icon name="plus" /> 가입 코드 만들기
          </button>
          {data.codes.length > 0 && (
            <div className="section">
              <div className="section-title">만든 코드</div>
              <div className="list">
                {data.codes.map((c) => (
                  <div key={c.id} className="row" style={{ alignItems: "flex-start" }}>
                    <div className="main">
                      <div style={{ fontWeight: 600 }}>
                        {c.label} <span className={`badge ${STATUS[c.status].badge}`}>{STATUS[c.status].label}</span>
                      </div>
                      <div className="num" style={{ fontSize: 20, fontWeight: 700, margin: "4px 0", opacity: c.status === "open" ? 1 : 0.5 }}>
                        {c.code}
                      </div>
                      <div className="meta">
                        {c.brandName ? `${c.brandName} 가맹점` : "다른 업체"} · {c.maxUses}곳 중 {c.usedCount}곳 가입
                        {c.status === "open" ? ` · ${formatShortDateKo(c.expiresAt.slice(0, 10))}까지` : ""}
                      </div>
                      {c.shops.length > 0 && <div className="meta">가입한 샵: {c.shops.join(", ")}</div>}
                      {c.status === "open" && (
                        <div className="chips" style={{ marginTop: 8 }}>
                          <button className="btn sm" onClick={() => void share(c)}>
                            <Icon name="share" /> 링크 보내기
                          </button>
                          <button className="btn sm" disabled={busy} onClick={() => stop(c)}>
                            <Icon name="ban" /> 멈추기
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="section">
            <div className="section-title">쓰고 있는 업체</div>
            <div className="list">
              {data.brands.map((b) => (
                <div key={b.id} className="row">
                  <div className="main">
                    <div style={{ fontWeight: 600 }}>{b.name}</div>
                    <div className="meta">{b.shops.length > 1 ? `가맹점 ${b.shops.length - 1}곳: ${b.shops.slice(1).join(", ")}` : "샵 1곳"}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}

function NewCode({ brands, onClose, onSaved }: { brands: SignupCodeOverview["brands"]; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [kind, setKind] = useState<"branch" | "other">("branch");
  const [brandId, setBrandId] = useState(brands[0]?.id ?? 0);
  const [label, setLabel] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const save = async () => {
    const ok = await run(() => api("/signup-codes", { body: { brandId: kind === "branch" ? brandId : null, label, maxUses } }));
    if (!ok) return;
    onSaved();
    app.toast("코드를 만들었어요. ‘링크 보내기’로 보내 주세요.");
    onClose();
  };
  return (
    <Sheet
      title="가입 코드 만들기"
      onClose={onClose}
      tall
      footer={
        <button className="btn big primary block" disabled={busy || !label.trim()} onClick={save}>
          만들기
        </button>
      }
    >
      <Group
        label="누가 가입하나요"
        hint={kind === "branch" ? "고른 브랜드로 묶이고, 본점 시술 메뉴가 그대로 들어가요." : "우리 브랜드와 상관없는 업체예요. 메뉴는 그 업체가 골라요."}
      >
        <Seg
          value={kind}
          onChange={setKind}
          options={[
            { value: "branch", label: "가맹점" },
            { value: "other", label: "다른 업체" },
          ]}
        />
      </Group>
      {kind === "branch" && brands.length > 1 && (
        <Field label="어느 브랜드의 가맹점인가요">
          <select className="select" value={brandId} onChange={(e) => setBrandId(Number(e.target.value))}>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="받는 곳 이름" hint="나만 보는 이름이에요.">
        <input className="input" value={label} maxLength={40} placeholder={kind === "branch" ? "예: 강남점" : "예: 하나네일"} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label="가입할 수 있는 샵 수" hint="한 곳에 하나씩 주는 게 가장 안전해요. 코드는 30일 동안 쓸 수 있어요.">
        <select className="select" value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))}>
          {USES.map((n) => (
            <option key={n} value={n}>
              {n}곳
            </option>
          ))}
        </select>
      </Field>
    </Sheet>
  );
}
