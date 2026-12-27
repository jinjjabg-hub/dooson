// 웹 예약 페이지 화면: 시술 고르기 → 날짜·시간 고르기 → 이름·번호 → 신청 확인.

import { html } from "hono/html";
import type { WeekHours } from "../../shared/types.ts";
import { formatPhone } from "../../shared/phone.ts";
import { formatDateKo, formatShortDateKo, formatTimeKo, toMinutes, WEEKDAYS_KO, weekdayOf } from "../../shared/time.ts";
import { layout, type Html } from "./layout.ts";

export interface ShopView {
  name: string;
  slug: string;
  phone: string | null;
  address: string;
  notice: string;
  hours: WeekHours;
  url: string;
  webBookingEnabled: boolean;
  /** 문자가 실제로 나갈 수 있는지 */
  smsReady: boolean;
}

export interface ServiceView {
  id: number;
  name: string;
  durationMin: number;
  price: number | null;
}

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const SCHEMA_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function won(n: number): string {
  return `${n.toLocaleString("ko-KR")}원`;
}

export function duration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h && m ? `${h}시간 ${m}분` : h ? `${h}시간` : `${m}분`;
}

function footer(shop: ShopView): Html {
  return html`<footer>
    <a href="/b/${shop.slug}/ask">예약 말고 다른 용건 남기기</a>
    ${shop.phone ? html`<span>전화 <a href="tel:${shop.phone}">${formatPhone(shop.phone)}</a></span>` : ""}
    <a href="/b/${shop.slug}/privacy">개인정보 처리 안내</a>
  </footer>`;
}

function hoursList(hours: WeekHours): Html {
  return html`<dl class="hours">
    ${DAY_ORDER.map((d) => {
      const h = hours[d];
      return html`<dt>${WEEKDAYS_KO[d]}요일</dt>
        <dd>${h ? `${h[0]} ~ ${h[1]}` : "쉬어요"}</dd>`;
    })}
  </dl>`;
}

export function shopPage(shop: ShopView, services: ServiceView[]): Html {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BeautySalon",
    name: shop.name,
    url: shop.url,
    ...(shop.phone ? { telephone: formatPhone(shop.phone) } : {}),
    ...(shop.address ? { address: shop.address } : {}),
    openingHoursSpecification: DAY_ORDER.filter((d) => shop.hours[d]).map((d) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: SCHEMA_DAYS[d],
      opens: shop.hours[d]![0],
      closes: shop.hours[d]![1],
    })),
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "시술",
      itemListElement: services.map((s) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: s.name, description: `소요 시간 ${duration(s.durationMin)}` },
        ...(s.price !== null ? { price: s.price, priceCurrency: "KRW" } : {}),
      })),
    },
  };
  const summary = services.map((s) => `${s.name}${s.price !== null ? ` ${won(s.price)}` : ""}`).join(", ");
  return layout(
    { title: `${shop.name} 예약`, description: `${shop.name} 온라인 예약. ${summary}`.slice(0, 160), jsonLd },
    html`<p class="eyebrow">예약하기</p>
      <h1>${shop.name}</h1>
      ${shop.address ? html`<p class="sub">${shop.address}</p>` : ""}
      ${shop.notice ? html`<p class="notice" style="margin-top:16px">${shop.notice}</p>` : ""}
      ${shop.webBookingEnabled && services.length
        ? html`<h2>시술을 골라 주세요</h2>
            <ul class="list">
              ${services.map(
                (s) => html`<li>
                  <a class="item" href="/b/${shop.slug}/book?m=${s.id}">
                    <span><strong>${s.name}</strong><span class="sub">${duration(s.durationMin)}</span></span>
                    <span class="price">${s.price !== null ? won(s.price) : "상담 후 결정"}</span>
                  </a>
                </li>`,
              )}
            </ul>`
        : html`<div class="card" style="margin-top:24px">
            <p><strong>지금은 전화로 예약을 받고 있어요.</strong></p>
            ${shop.phone ? html`<p style="margin-top:12px"><a class="btn" href="tel:${shop.phone}">전화하기 ${formatPhone(shop.phone)}</a></p>` : ""}
          </div>`}
      <h2>영업시간</h2>
      ${hoursList(shop.hours)}
      ${footer(shop)}`,
  );
}

function steps(active: 1 | 2 | 3): Html {
  const names = ["시술", "날짜·시간", "예약자 정보"];
  return html`<ol class="steps">
    ${names.map((n, i) => html`<li class="${i + 1 === active ? "on" : ""}">${i + 1}. ${n}${i < 2 ? " ›" : ""}</li>`)}
  </ol>`;
}

export function datePage(shop: ShopView, service: ServiceView, days: { date: string; count: number }[], selected: string | null, slots: string[] | null): Html {
  // 달력처럼 일요일부터 7칸. 첫 주 앞과 마지막 주 뒤는 빈칸.
  const lead = days.length ? weekdayOf(days[0].date) : 0;
  const tail = (7 - ((lead + days.length) % 7)) % 7;
  const base = `/b/${shop.slug}/book?m=${service.id}`;
  const am = (slots ?? []).filter((t) => toMinutes(t) < 12 * 60);
  const pm = (slots ?? []).filter((t) => toMinutes(t) >= 12 * 60);
  const slotGrid = (list: string[]) =>
    html`<div class="grid">${list.map((t) => html`<a class="chip" href="${base}&d=${selected}&t=${t}">${formatTimeKo(t)}</a>`)}</div>`;

  return layout(
    { title: `${service.name} 예약 · ${shop.name}`, noindex: true },
    html`<a class="back" href="/b/${shop.slug}">‹ 시술 다시 고르기</a>
      ${steps(2)}
      <h1>${service.name}</h1>
      <p class="sub">${duration(service.durationMin)}${service.price !== null ? ` · ${won(service.price)}` : ""}</p>
      <h2>날짜</h2>
      <div class="cal" role="group" aria-label="날짜 고르기">
        ${WEEKDAYS_KO.map((w, i) => html`<span class="wd${i === 0 ? " sun" : ""}" aria-hidden="true">${w}</span>`)}
        ${Array.from({ length: lead }, () => html`<span></span>`)}
        ${days.map((d, i) => {
          const day = Number(d.date.slice(8, 10));
          const top = i === 0 ? "오늘" : day === 1 ? `${Number(d.date.slice(5, 7))}월` : "";
          const name = `${formatShortDateKo(d.date)}`;
          const inner = html`<small>${top}</small>${day}`;
          if (d.count === 0) return html`<span class="d off" aria-label="${name} 예약 불가">${inner}</span>`;
          return html`<a class="d${d.date === selected ? " on" : ""}" href="${base}&d=${d.date}#times" aria-label="${name}"${d.date === selected ? html` aria-current="date"` : ""}>${inner}</a>`;
        })}
        ${Array.from({ length: tail }, () => html`<span></span>`)}
      </div>
      ${selected
        ? html`<h2 id="times">${formatDateKo(selected)} 시간</h2>
            ${slots && slots.length
              ? html`${am.length ? html`<p class="daygroup">오전</p>${slotGrid(am)}` : ""}
                ${pm.length ? html`<p class="daygroup">오후</p>${slotGrid(pm)}` : ""}`
              : html`<p class="sub">이 날은 예약할 수 있는 시간이 없어요. 다른 날을 골라 주세요.</p>`}`
        : html`<p class="sub" style="margin-top:12px">흐린 날은 쉬는 날이거나 예약이 다 찼어요.</p>`}
      ${footer(shop)}`,
  );
}

export interface FormValues {
  name: string;
  phone: string;
  memo: string;
  /** (선택) 재방문 안내·혜택 문자 수신 동의 */
  adConsent?: boolean;
}

export function formPage(shop: ShopView, service: ServiceView, date: string, time: string, values: FormValues, error: string | null): Html {
  return layout(
    { title: `예약자 정보 · ${shop.name}`, noindex: true },
    html`<a class="back" href="/b/${shop.slug}/book?m=${service.id}&d=${date}#times">‹ 시간 다시 고르기</a>
      ${steps(3)}
      <h1>예약 신청</h1>
      <dl class="summary card" style="margin-top:12px">
        <dt>시술</dt>
        <dd>${service.name}</dd>
        <dt>날짜</dt>
        <dd>${formatDateKo(date)}</dd>
        <dt>시간</dt>
        <dd>${formatTimeKo(time)} (${duration(service.durationMin)})</dd>
        ${service.price !== null ? html`<dt>가격</dt><dd>${won(service.price)}</dd>` : ""}
      </dl>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
      <form method="post" action="/b/${shop.slug}/book">
        <input type="hidden" name="m" value="${service.id}" />
        <input type="hidden" name="d" value="${date}" />
        <input type="hidden" name="t" value="${time}" />
        <div class="hp" aria-hidden="true"><label>웹사이트<input type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>
        <label for="name">이름</label>
        <input type="text" id="name" name="name" value="${values.name}" autocomplete="name" required maxlength="30" />
        <label for="phone">휴대폰 번호 <span class="hint">${shop.smsReady ? "예약 안내 문자를 보내 드려요" : "예약 확인 때문에 연락드릴 수 있어요"}</span></label>
        <input type="tel" id="phone" name="phone" value="${values.phone}" inputmode="numeric" autocomplete="tel" placeholder="010-0000-0000" required maxlength="20" />
        <label for="memo">요청 사항 <span class="hint">없으면 비워 두세요</span></label>
        <textarea id="memo" name="memo" maxlength="300" placeholder="예: 처음 방문이에요">${values.memo}</textarea>
        <label class="check">
          <input type="checkbox" name="consent" value="1" required />
          <span>예약 확인과 안내 문자를 위해 이름과 휴대폰 번호를 모으고 쓰는 데 동의해요. <a href="/b/${shop.slug}/privacy" target="_blank" rel="noopener">자세히 보기</a></span>
        </label>
        <label class="check">
          <input type="checkbox" name="ad_consent" value="1" ${values.adConsent ? "checked" : ""} />
          <span>(선택) 다시 올 때가 되면 알려 주는 안내와 혜택 문자를 받을게요. 광고 문자이고, 언제든 거부할 수 있어요.</span>
        </label>
        <p style="margin-top:24px"><button class="btn" type="submit">예약 신청하기</button></p>
        <p class="sub" style="margin-top:8px">샵에서 확인하면 예약이 확정돼요.</p>
      </form>
      ${footer(shop)}`,
  );
}

export interface RequestView {
  status: string;
  serviceName: string;
  startAt: string;
  name: string;
}

export function requestPage(shop: ShopView, token: string, r: RequestView, confirmSms: boolean, justCreated: boolean, error: string | null): Html {
  const [date, time] = r.startAt.split("T");
  const head: Record<string, [string, string]> = {
    requested: [
      justCreated ? "신청했어요" : "확인을 기다리고 있어요",
      confirmSms ? "샵에서 확인하면 문자로 알려 드려요." : "샵에서 확인한 뒤 연락드려요.",
    ],
    confirmed: ["예약이 확정됐어요", "바꾸거나 취소하려면 샵에 연락해 주세요."],
    completed: ["지난 예약이에요", "다시 예약하려면 아래 버튼을 눌러 주세요."],
    no_show: ["지난 예약이에요", "다시 예약하려면 아래 버튼을 눌러 주세요."],
    cancelled: ["취소된 신청이에요", "다시 예약하려면 아래 버튼을 눌러 주세요."],
  };
  const [title, desc] = head[r.status] ?? head.requested;
  return layout(
    { title: `${title} · ${shop.name}`, noindex: true },
    html`<p class="eyebrow">${shop.name}</p>
      <p class="status">${title}</p>
      <p class="sub">${desc}</p>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
      <dl class="summary card" style="margin-top:16px">
        <dt>예약자</dt>
        <dd>${r.name}</dd>
        <dt>시술</dt>
        <dd>${r.serviceName}</dd>
        <dt>날짜</dt>
        <dd>${formatDateKo(date)}</dd>
        <dt>시간</dt>
        <dd>${formatTimeKo(time)}</dd>
      </dl>
      <p class="sub" style="margin-top:12px">이 화면 주소를 저장해 두면 신청 상태를 다시 볼 수 있어요.</p>
      <div style="margin-top:20px">
        ${r.status === "requested"
          ? html`<form method="post" action="/b/${shop.slug}/r/${token}/cancel">
              <button class="btn ghost" type="submit">신청 취소하기</button>
            </form>`
          : r.status === "confirmed" && shop.phone
            ? html`<a class="btn ghost" href="tel:${shop.phone}">샵에 전화하기</a>`
            : html`<a class="btn" href="/b/${shop.slug}">다시 예약하기</a>`}
      </div>
      ${footer(shop)}`,
  );
}

export function askPage(shop: ShopView, values: FormValues & { body: string }, error: string | null, done: boolean): Html {
  if (done) {
    return layout(
      { title: `문의를 남겼어요 · ${shop.name}`, noindex: true },
      html`<p class="eyebrow">${shop.name}</p>
        <p class="status">문의를 남겼어요</p>
        <p class="sub">샵에서 확인하고 연락드릴게요.</p>
        <p style="margin-top:24px"><a class="btn ghost" href="/b/${shop.slug}">예약 페이지로</a></p>
        ${footer(shop)}`,
    );
  }
  return layout(
    { title: `문의 남기기 · ${shop.name}`, noindex: true },
    html`<a class="back" href="/b/${shop.slug}">‹ 예약 페이지로</a>
      <h1>다른 용건 남기기</h1>
      <p class="sub">시술 상담, 예약 변경, 궁금한 점을 남겨 주세요. 샵에서 확인하고 연락드려요.</p>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
      <form method="post" action="/b/${shop.slug}/ask">
        <div class="hp" aria-hidden="true"><label>웹사이트<input type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>
        <label for="name">이름</label>
        <input type="text" id="name" name="name" value="${values.name}" autocomplete="name" required maxlength="30" />
        <label for="phone">휴대폰 번호</label>
        <input type="tel" id="phone" name="phone" value="${values.phone}" inputmode="numeric" autocomplete="tel" placeholder="010-0000-0000" required maxlength="20" />
        <label for="body">내용</label>
        <textarea id="body" name="body" maxlength="1000" required>${values.body}</textarea>
        <label class="check">
          <input type="checkbox" name="consent" value="1" required />
          <span>답변 연락을 위해 이름과 휴대폰 번호를 모으고 쓰는 데 동의해요. <a href="/b/${shop.slug}/privacy" target="_blank" rel="noopener">자세히 보기</a></span>
        </label>
        <p style="margin-top:24px"><button class="btn" type="submit">남기기</button></p>
      </form>
      ${footer(shop)}`,
  );
}

export function privacyPage(shop: ShopView, aiEnabled: boolean): Html {
  return layout(
    { title: `개인정보 처리 안내 · ${shop.name}` },
    html`<a class="back" href="/b/${shop.slug}">‹ 예약 페이지로</a>
      <h1>개인정보 처리 안내</h1>
      <p class="sub">${shop.name}은(는) 예약을 받고 안내하기 위해 아래처럼 개인정보를 모으고 씁니다.</p>
      <div class="card" style="margin-top:16px">
        <p><strong>모으는 정보</strong><br />이름, 휴대폰 번호, 요청 사항(적은 경우), 예약·시술 기록</p>
        <p style="margin-top:12px"><strong>쓰는 곳</strong><br />예약 확인, 예약 안내·변경 연락, 시술 기록 관리</p>
        <p style="margin-top:12px"><strong>보관 기간</strong><br />마지막 방문 또는 예약일로부터 3년. 지워 달라고 하시면 바로 지웁니다.</p>
        <p style="margin-top:12px"><strong>맡기는 곳</strong><br />문자 발송: 솔라피(휴대폰 번호, 문자 내용)${aiEnabled
          ? html`<br />예약 내용 정리(국외 이전): Anthropic, PBC(미국) — 샵이 말·문자 캡처로 예약을 넣을 때마다 그 문장이나 사진을 암호화된 통신으로 보내 날짜·시간·이름을 읽게 합니다. Anthropic은 받은 내용을 정해진 기간(현재 30일) 보관한 뒤 지우고, 샵 앱은 예약을 확정하면 원문을 지웁니다.`
          : ""}</p>
        <p style="margin-top:12px"><strong>동의하지 않을 권리</strong><br />동의하지 않으셔도 되며, 이 경우 전화로 예약하실 수 있습니다.</p>
        <p style="margin-top:12px"><strong>문의·삭제 요청</strong><br />${shop.phone ? formatPhone(shop.phone) : "샵에 직접 연락해 주세요."}</p>
      </div>`,
  );
}
