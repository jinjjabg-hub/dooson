// 재방문 안내 문자: 시술마다 '받고 나서 얼마 뒤'에 보낼 문자를 정한다. 광고 문자라서 동의한 고객에게만 간다.

import { useState } from "react";
import type { FollowupOverview, FollowupRule, FollowupUnit } from "../../../shared/types.ts";
import { DEFAULT_TEMPLATES, FOLLOWUP_UNIT_LABEL, followupPeriodText } from "../../../shared/sms.ts";
import { api } from "../lib/api.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { Icon } from "../components/Icon.tsx";
import { ConfirmSheet, ErrorBox, Field, Group, Loading, Notice, Seg, Sheet, Switch, SwitchRow } from "../components/ui.tsx";
import { TemplateEditor, useSettings } from "./Settings.tsx";

const UNIT_OPTIONS: { value: FollowupUnit; label: string }[] = (["day", "week", "month", "year"] as const).map((u) => ({
  value: u,
  label: FOLLOWUP_UNIT_LABEL[u],
}));

/** 처음 만들 때 고르기 쉬운 기간 */
const QUICK: { amount: number; unit: FollowupUnit }[] = [
  { amount: 1, unit: "month" },
  { amount: 3, unit: "month" },
  { amount: 6, unit: "month" },
  { amount: 1, unit: "year" },
];

export function FollowupSettings() {
  const app = useApp();
  const { s } = useSettings();
  const { data, error, reload } = useData<FollowupOverview>("/followups");
  const toggle = useAction();
  const ready = !!s.followupOptout.trim();

  const openEdit = (rule?: FollowupRule, preset?: { amount: number; unit: FollowupUnit }) =>
    app.open((close) => <FollowupEdit rule={rule} preset={preset} onClose={close} onSaved={reload} />);

  const setEnabled = async (rule: FollowupRule, enabled: boolean) => {
    const ok = await toggle.run(() => api(`/followups/${rule.id}`, { method: "PATCH", body: { enabled } }));
    if (!ok) return;
    reload();
    app.toast(enabled ? "켰어요. 오늘부터 기간이 찬 손님에게 보내요." : "껐어요.");
  };

  return (
    <>
      <div className="hint" style={{ margin: "0 4px 12px", fontSize: 14, color: "var(--text-3)" }}>
        시술을 받고 정한 기간이 지나면 다시 오시라고 문자를 보내요. 예: 속눈썹 펌 3개월 뒤, 반영구 1년 뒤. 그 사이에 다시 왔거나 예약해 둔 손님에게는 보내지 않아요.
      </div>

      <Notice kind="accent" icon="alert">
        다시 오라는 문자는 법으로 <b>광고 문자</b>예요. 그래서
        <br />· 광고 문자 받기에 동의한 고객에게만 보내요
        <br />· 문자 맨 앞에 ‘(광고)’, 끝에 무료 수신거부 안내가 붙어요
        <br />· 밤 9시부터 아침 8시까지는 보내지 않아요
      </Notice>

      {data && (
        <div className="section">
          <div className="section-title">받는 고객</div>
          <div className="list">
            <div className="row">
              <div className="main">
                <div style={{ fontWeight: 600 }}>
                  동의한 고객 {data.consentCount}명 <span className="meta">/ 전체 {data.customerCount}명</span>
                </div>
                <div className="meta">고객 카드에서 ‘광고 문자 받기’를 켜거나, 손님이 웹 예약 때 직접 골라요.</div>
              </div>
            </div>
          </div>
        </div>
      )}

      <FollowupCommon />

      <div className="section">
        <div className="section-title">보낼 문자</div>
        {error && <ErrorBox text={error} onRetry={reload} />}
        {!data && !error && <Loading />}
        {data && data.rules.length > 0 && (
          <div className="list">
            {data.rules.map((r) => (
              <div key={r.id} className="row">
                <button className="main" style={{ textAlign: "left" }} onClick={() => openEdit(r)}>
                  <div style={{ fontWeight: 600 }}>{r.name}</div>
                  <div className="meta">
                    {menuText(app.boot.menu, r.menuIds)} 받고 {followupPeriodText(r.afterAmount, r.afterUnit)} 뒤 · 보낸 문자 {r.sentCount}통
                  </div>
                </button>
                <Switch checked={r.enabled} label={`${r.name} 켜기`} onChange={(v) => void setEnabled(r, v)} />
              </div>
            ))}
          </div>
        )}
        {data && data.rules.length === 0 && (
          <>
            <div className="meta" style={{ margin: "0 4px 8px" }}>
              아직 없어요. 기간을 골라 시작해요.
            </div>
            <div className="chips">
              {QUICK.map((q) => (
                <button key={`${q.amount}${q.unit}`} className="chip" disabled={!ready} onClick={() => openEdit(undefined, q)}>
                  {followupPeriodText(q.amount, q.unit)} 뒤
                </button>
              ))}
            </div>
          </>
        )}
        <button className="btn block" style={{ marginTop: 12 }} disabled={!ready} onClick={() => openEdit()}>
          <Icon name="plus" /> 재방문 안내 추가
        </button>
        {!ready && (
          <div className="meta" style={{ margin: "8px 4px 0" }}>
            위의 ‘수신거부 안내’를 먼저 넣어 주세요.
          </div>
        )}
      </div>
    </>
  );
}

function menuText(menu: { id: number; name: string }[], ids: number[]): string {
  if (!ids.length) return "모든 시술";
  const names = ids.map((id) => menu.find((m) => m.id === id)?.name).filter(Boolean) as string[];
  if (!names.length) return "지운 시술";
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} 외 ${names.length - 2}개` : names.join(", ");
}

/** 모든 규칙이 같이 쓰는 것: 보내는 시각, 수신거부 안내 */
function FollowupCommon() {
  const { s, save, busy } = useSettings();
  const [time, setTime] = useState(s.followupTime);
  const [optout, setOptout] = useState(s.followupOptout);
  const dirty = time !== s.followupTime || optout !== s.followupOptout;
  return (
    <div className="section">
      <div className="section-title">보내는 방법</div>
      <Field label="보내는 시각" hint="오전 8시부터 저녁 9시 전까지만 돼요. 기간이 찬 날 이 시각에 보내요.">
        <input className="input" type="time" min="08:00" max="20:59" value={time} onChange={(e) => setTime(e.target.value)} />
      </Field>
      <Field
        label="수신거부 안내"
        hint="문자 끝에 붙어요. 손님이 돈 안 들이고 거부할 수 있어야 해요. 문자 서비스(솔라피 등)에서 080 수신거부 번호를 받아 적어 주세요."
      >
        <input className="input" value={optout} maxLength={40} placeholder="무료거부 080-000-0000" onChange={(e) => setOptout(e.target.value)} />
      </Field>
      <button
        className="btn primary block"
        disabled={!dirty || busy}
        onClick={() => void save({ followupTime: time, followupOptout: optout }, "저장했어요.")}
      >
        {busy ? "저장하는 중…" : dirty ? "저장" : "저장됨"}
      </button>
    </div>
  );
}

function FollowupEdit({
  rule,
  preset,
  onClose,
  onSaved,
}: {
  rule?: FollowupRule;
  preset?: { amount: number; unit: FollowupUnit };
  onClose: () => void;
  onSaved: () => void;
}) {
  const app = useApp();
  const { busy, run } = useAction();
  const menu = app.boot.menu.filter((m) => m.active || rule?.menuIds.includes(m.id));
  const [menuIds, setMenuIds] = useState<number[]>(rule?.menuIds ?? []);
  const [amount, setAmount] = useState(String(rule?.afterAmount ?? preset?.amount ?? 3));
  const [unit, setUnit] = useState<FollowupUnit>(rule?.afterUnit ?? preset?.unit ?? "month");
  const [tpl, setTpl] = useState(rule?.template ?? DEFAULT_TEMPLATES.followup);
  const [name, setName] = useState(rule?.name ?? "");
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const n = Number(amount.replace(/\D/g, ""));
  const valid = Number.isInteger(n) && n >= 1 && !!tpl.trim();

  const pick = (id: number) => setMenuIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const save = async () => {
    const body = { menuIds, afterAmount: n, afterUnit: unit, template: tpl, enabled, name: rule ? name : name || undefined };
    const ok = await run(() => (rule ? api(`/followups/${rule.id}`, { method: "PATCH", body }) : api("/followups", { body })));
    if (!ok) return;
    onSaved();
    app.toast(rule ? "고쳤어요." : "만들었어요. 오늘부터 기간이 찬 손님에게 보내요.");
    onClose();
  };

  const remove = async () => {
    if (!rule) return;
    const ok = await run(() => api(`/followups/${rule.id}`, { method: "DELETE" }));
    if (!ok) return;
    onSaved();
    app.toast("지웠어요.");
    onClose();
  };

  return (
    <Sheet
      title={rule ? "재방문 안내 고치기" : "재방문 안내 추가"}
      onClose={onClose}
      tall
      footer={
        <button className="btn big primary block" disabled={!valid || busy} onClick={save}>
          저장
        </button>
      }
    >
      <Group label="어떤 시술을 받은 손님에게" hint="여러 개 고를 수 있어요. 아무것도 안 고르면 모든 시술이에요.">
        <div className="chips">
          <button type="button" className="chip" aria-pressed={menuIds.length === 0} onClick={() => setMenuIds([])}>
            모든 시술
          </button>
          {menu.map((m) => (
            <button key={m.id} type="button" className="chip" aria-pressed={menuIds.includes(m.id)} onClick={() => pick(m.id)}>
              {m.name}
            </button>
          ))}
        </div>
      </Group>
      <Group label="받고 나서 얼마 뒤에" hint={valid ? `시술 받은 날부터 ${followupPeriodText(n, unit)} 지난 날 보내요.` : undefined}>
        <div className="input-row" style={{ alignItems: "center" }}>
          <input
            className="input num"
            inputMode="numeric"
            aria-label="기간 숫자"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/\D/g, "").slice(0, 3))}
            style={{ maxWidth: 96 }}
          />
          <Seg value={unit} options={UNIT_OPTIONS} onChange={setUnit} />
        </div>
      </Group>
      <div className="section-title">보낼 문구</div>
      <div className="meta" style={{ margin: "-4px 4px 8px" }}>
        ‘(광고)’와 수신거부 안내는 저절로 붙어요. 아래 미리보기가 실제로 가는 모양이에요.
      </div>
      <TemplateEditor
        value={tpl}
        onChange={setTpl}
        vars={["샵이름", "고객이름", "시술", "기간", "예약링크", "매장번호"]}
        preview={{ path: "/followups/preview", body: { afterAmount: valid ? n : 1, afterUnit: unit, menuId: menuIds[0] ?? null } }}
      />
      <Field label="이름" hint="목록에 보이는 이름이에요. 비우면 ‘속눈썹 펌 3개월’처럼 저절로 지어요.">
        <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="list">
        <SwitchRow title="보내기" sub="끄면 보내지 않아요. 다시 켜면 그날부터 기간이 찬 손님에게 보내요." checked={enabled} onChange={setEnabled} />
      </div>
      {rule && (
        <button className="btn block ghost" style={{ marginTop: 16, color: "var(--danger)" }} disabled={busy} onClick={() => setConfirmDelete(true)}>
          지우기
        </button>
      )}
      {confirmDelete && (
        <ConfirmSheet
          title="이 재방문 안내를 지울까요?"
          body="이미 보낸 문자 기록은 문자 발송 내역에 남아요."
          confirmLabel="지우기"
          danger
          onConfirm={remove}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </Sheet>
  );
}
