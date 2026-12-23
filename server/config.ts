// 환경 변수에서 설정을 읽는다. 값의 뜻은 .env.example에 적어 두었다.

export interface Config {
  port: number;
  publicUrl: string;
  dbPath: string;
  signupCode: string;
  secureCookies: boolean;
  /** 앞에 프록시(nginx, 클라우드 로드밸런서)가 있으면 X-Forwarded-For로 손님 IP를 읽는다. */
  trustProxy: boolean;
  sms: {
    provider: "console" | "solapi";
    solapiApiKey: string;
    solapiApiSecret: string;
    defaultSender: string;
  };
  ai: {
    enabled: boolean;
    model: string;
    effort: "low" | "medium" | "high" | "xhigh" | "max";
  };
  push: {
    publicKey: string;
    privateKey: string;
    subject: string;
  };
  jobsEnabled: boolean;
}

function flag(v: string | undefined): boolean | null {
  if (v === undefined || v === "" || v === "auto") return null;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, "");
  const provider = env.SMS_PROVIDER === "solapi" ? "solapi" : "console";
  const effort = (["low", "medium", "high", "xhigh", "max"] as const).find((e) => e === env.AI_EFFORT) ?? "low";
  const hasAnthropicCredential = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE);
  return {
    port,
    publicUrl,
    dbPath: env.DB_PATH ?? "data/dooson.db",
    signupCode: env.SIGNUP_CODE ?? "",
    secureCookies: publicUrl.startsWith("https://"),
    trustProxy: flag(env.TRUST_PROXY) ?? false,
    sms: {
      provider,
      solapiApiKey: env.SOLAPI_API_KEY ?? "",
      solapiApiSecret: env.SOLAPI_API_SECRET ?? "",
      defaultSender: (env.SMS_DEFAULT_SENDER ?? "").replace(/\D/g, ""),
    },
    ai: {
      enabled: flag(env.AI_ENABLED) ?? hasAnthropicCredential,
      model: env.AI_MODEL || "claude-opus-5-6",
      effort,
    },
    push: {
      publicKey: env.VAPID_PUBLIC_KEY ?? "",
      privateKey: env.VAPID_PRIVATE_KEY ?? "",
      subject: env.VAPID_SUBJECT || (publicUrl.startsWith("https://") ? publicUrl : "mailto:admin@example.com"),
    },
    jobsEnabled: flag(env.JOBS_ENABLED) ?? true,
  };
}
