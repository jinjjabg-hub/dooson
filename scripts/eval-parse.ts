// 말로 예약 인식률을 잰다.
//   npm run eval:parse                      → eval/voice-samples.json, 규칙만
//   npm run eval:parse -- 내파일.json        → 다른 문장 파일
//   npm run eval:parse -- --ai              → 규칙으로 부족할 때 AI도 쓴다 (AI 켜기 필요, 비용 발생)
//
// 통과 기준(개발 기획서): 실제 문장 30개 중 27개가 이름·날짜·시간·시술 모두 맞을 것.

import { readFileSync } from "node:fs";
import { loadConfig } from "../server/config.ts";
import { ClaudeExtractor } from "../server/parse/ai.ts";
import { parseInput, type ParseEnv } from "../server/parse/index.ts";
import type { Role, WeekHours } from "../shared/types.ts";

interface SampleFile {
  today: string;
  now: string;
  hours: WeekHours;
  shopName: string;
  menu: { name: string; aliases: string; durationMin: number }[];
  staff: { name: string; role: Role }[];
  samples: {
    text: string;
    source?: "voice" | "paste";
    expect: { name: string | null; date: string | null; time: string | null; service: string | null };
  }[];
}

const args = process.argv.slice(2);
const useAi = args.includes("--ai");
const file = args.find((a) => !a.startsWith("--")) ?? "eval/voice-samples.json";
const data = JSON.parse(readFileSync(file, "utf8")) as SampleFile;

const config = loadConfig();
if (useAi && !config.ai.enabled) {
  console.error("--ai를 쓰려면 ANTHROPIC_API_KEY를 넣거나, `ant auth login` 후 AI_ENABLED=1을 설정하세요.");
  process.exit(1);
}

const menu = data.menu.map((m, i) => ({ id: i + 1, ...m }));
const env: ParseEnv = {
  today: data.today,
  nowTime: data.now,
  hours: data.hours,
  menu,
  menuDetail: menu,
  staff: data.staff.map((s, i) => ({ id: i + 1, ...s })),
  shopName: data.shopName,
  extractor: useAi ? new ClaudeExtractor(config.ai) : null,
};

const fields = ["name", "date", "time", "service"] as const;
const perField: Record<(typeof fields)[number], number> = { name: 0, date: 0, time: 0, service: 0 };
let allRight = 0;
const misses: string[] = [];

for (const [i, sample] of data.samples.entries()) {
  const out = await parseInput({ source: sample.source ?? "voice", text: sample.text }, env);
  const got = out.ok
    ? {
        name: out.draft.name,
        date: out.draft.date,
        time: out.draft.time,
        service: menu.find((m) => m.id === out.draft.menuItemId)?.name ?? out.draft.serviceText,
      }
    : { name: null, date: null, time: null, service: null };
  const wrong = fields.filter((f) => (got[f] ?? null) !== (sample.expect[f] ?? null));
  for (const f of fields) if (!wrong.includes(f)) perField[f]++;
  if (wrong.length === 0) allRight++;
  else {
    misses.push(
      `${String(i + 1).padStart(2)}. ${sample.text}\n    ` +
        wrong.map((f) => `${f}: 기대 ${sample.expect[f] ?? "없음"} / 결과 ${got[f] ?? "없음"}`).join(", "),
    );
  }
}

const n = data.samples.length;
console.log(`\n문장 ${n}개, 엔진: ${useAi ? `규칙 + AI (${config.ai.model})` : "규칙만"}`);
for (const f of fields) console.log(`  ${f.padEnd(8)} ${perField[f]}/${n}`);
console.log(`  모두 맞음  ${allRight}/${n} (${Math.round((allRight / n) * 100)}%)`);
if (misses.length) console.log(`\n틀린 문장\n${misses.join("\n")}`);
const target = Math.ceil(n * 0.9);
console.log(`\n기준: ${n}개 중 ${target}개 이상 → ${allRight >= target ? "통과" : "미달"}`);
process.exitCode = allRight >= target ? 0 : 1;
