// 말로 부르기: 휴대폰 비서로 두손을 불러 손 안 대고 예약을 넣는다.
// 아이폰은 시리 단축어가 받아 적은 말을 내 주소로 보내고, 갤럭시는 두손을 열면 바로 듣는다.

import { useState, type ReactNode } from "react";
import { api } from "../lib/api.ts";
import { listenOnOpen, setListenOnOpen } from "../lib/handsfree.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { Icon } from "../components/Icon.tsx";
import { ConfirmSheet, ErrorBox, Loading, Notice, SwitchRow } from "../components/ui.tsx";
import { CopyBox } from "./Settings.tsx";

export function VoiceSettings() {
  return (
    <>
      <div className="hint" style={{ margin: "0 4px 16px", fontSize: 14, color: "var(--text-3)" }}>
        시술 중에도 손을 쓰지 않고 예약을 넣어요. 이름, 날짜, 시간, 시술을 말하면 돼요. 예: “김민지 30일 오후 2시 속눈썹 펌”. 모두 확실하고 그 시간이 비어 있으면 바로
        예약표에 들어가고, 애매하면 ‘확인해 주세요’에 남아요.
      </div>
      <Galaxy />
      <Iphone />
    </>
  );
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol style={{ margin: "8px 4px 0", paddingLeft: 20, fontSize: 15, lineHeight: 1.7 }}>
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ol>
  );
}

function Galaxy() {
  const app = useApp();
  const [on, setOn] = useState(listenOnOpen());
  return (
    <div className="section">
      <div className="section-title">갤럭시 · 안드로이드</div>
      <div className="list">
        <SwitchRow
          title="두손을 열면 바로 듣기"
          sub="이 휴대폰에만 적용돼요. 앱을 열거나 다시 앞으로 가져오면 바로 받아 적어요."
          checked={on}
          onChange={(v) => {
            setOn(v);
            setListenOnOpen(v);
            app.toast(v ? "이제 두손을 열면 바로 들어요." : "껐어요.");
          }}
        />
      </div>
      <Steps
        items={[
          <>크롬이나 삼성 인터넷에서 두손을 열고 메뉴의 ‘홈 화면에 추가’(앱 설치)를 눌러요.</>,
          <>위의 ‘두손을 열면 바로 듣기’를 켜요.</>,
          <>
            <b>“하이 빅스비, 두손 열어줘”</b> 하고 말한 뒤 예약 내용을 말해요. “헤이 구글, 두손 열어줘”도 돼요.
          </>,
          <>처음 한 번은 마이크를 허용해 달라고 물어요. ‘허용’을 눌러 주세요.</>,
        ]}
      />
      <div style={{ marginTop: 12 }}>
        <Notice icon="alert">휴대폰이 잠겨 있으면 먼저 잠금을 풀어 달라고 해요. 얼굴 인식이나 지문을 켜 두면 편해요.</Notice>
      </div>
    </div>
  );
}

function Iphone() {
  const app = useApp();
  const { data, error, reload } = useData<{ url: string | null }>("/me/voice");
  const { busy, run } = useAction();
  const [confirm, setConfirm] = useState(false);
  const make = async () => {
    const ok = await run(() => api<{ url: string }>("/me/voice", { body: {} }));
    if (!ok) return;
    reload();
    app.toast("내 주소를 만들었어요.");
  };
  return (
    <div className="section">
      <div className="section-title">아이폰 (시리)</div>
      {error && <ErrorBox text={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && !data.url && (
        <button className="btn primary block" disabled={busy} onClick={make}>
          <Icon name="plus" /> 시리용 내 주소 만들기
        </button>
      )}
      {data?.url && (
        <>
          <CopyBox text={data.url} label="주소" />
          <div className="meta" style={{ margin: "6px 4px 0" }}>
            이 주소를 아는 사람은 내 이름으로 예약을 넣을 수 있어요. 다른 사람에게 보내지 마세요.
          </div>
        </>
      )}
      <Steps
        items={[
          <>위에서 주소를 만들고 ‘복사’를 눌러요.</>,
          <>
            아이폰의 <b>단축어</b> 앱 › 오른쪽 위 <b>+</b>를 눌러요.
          </>,
          <>
            <b>‘텍스트 받아쓰기’</b>를 찾아 넣어요. 언어는 한국어로 해요.
          </>,
          <>
            <b>‘URL의 콘텐츠 가져오기’</b>를 넣고, URL 자리에 복사한 주소를 붙여 넣어요. ‘보기’를 눌러 방법은 <b>POST</b>, 요청 본문은 <b>JSON</b>으로 하고, 필드를 하나 더해
            키는 <b>text</b>, 값은 <b>받아쓴 텍스트</b>로 골라요.
          </>,
          <>
            <b>‘텍스트 말하기’</b>를 넣어요. 말할 것은 ‘URL의 콘텐츠’예요.
          </>,
          <>
            단축어 이름을 <b>두손 예약</b>으로 바꾸고 저장해요.
          </>,
          <>
            이제 <b>“시리야, 두손 예약”</b> 하고, 시리가 들을 준비가 되면 예약 내용을 말해요. 넣은 결과를 시리가 읽어 줘요.
          </>,
        ]}
      />
      {data?.url && (
        <button className="btn block ghost" style={{ marginTop: 16 }} disabled={busy} onClick={() => setConfirm(true)}>
          주소 새로 만들기
        </button>
      )}
      {confirm && (
        <ConfirmSheet
          title="주소를 새로 만들까요?"
          body="옛 주소는 바로 못 써요. 단축어의 주소도 새 주소로 바꿔 주세요."
          confirmLabel="새로 만들기"
          onConfirm={make}
          onClose={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
