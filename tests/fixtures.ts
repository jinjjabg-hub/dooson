// 테스트에서 함께 쓰는 가상의 샵. 2026-12-23은 수요일이다.
import type { ParseContext } from "../server/parse/korean.ts";
import type { WeekHours } from "../shared/types.ts";

export const HOURS: WeekHours = [
  null,
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
  ["10:00", "20:00"],
];

export const MENU = [
  { id: 1, name: "속눈썹 연장", aliases: "연장", durationMin: 120 },
  { id: 2, name: "속눈썹 펌", aliases: "펌, 래쉬펌", durationMin: 60 },
  { id: 3, name: "속눈썹 리터치", aliases: "리터치", durationMin: 60 },
  { id: 4, name: "반영구 눈썹", aliases: "눈썹 문신", durationMin: 120 },
  { id: 5, name: "반영구 아이라인", aliases: "아이라인", durationMin: 90 },
  { id: 6, name: "젤네일", aliases: "젤", durationMin: 90 },
  { id: 7, name: "젤 제거", aliases: "", durationMin: 30 },
  { id: 8, name: "피부관리", aliases: "관리", durationMin: 60 },
];

export const STAFF = [
  { id: 1, name: "이지은", role: "owner" as const },
  { id: 2, name: "박수진", role: "staff" as const },
];

export const CTX: ParseContext = {
  today: "2026-12-23",
  nowTime: "14:00",
  hours: HOURS,
  menu: MENU,
  staff: STAFF,
  shopName: "두손뷰티",
};

export function menuName(id: number | null): string | null {
  return MENU.find((m) => m.id === id)?.name ?? null;
}
