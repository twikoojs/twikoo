/**
 * 反垃圾与验证码服务（1.x utils/spam.js + utils/index.js 的 captcha/limit 部分
 * 语义对齐）。
 *
 * 链路（COMMENT_SUBMIT）：
 * 1. preCheckSpam 预检（长度 / 屏蔽词 / 人工审核标记 / 违禁词）——按需加载纯文本转换器；
 * 2. checkCaptcha 验证码（Turnstile / Geetest / Cap 内嵌或外部）；
 * 3. limitFilter 频率限制（单 IP 与全站 10 分钟窗口）；
 * 4. postCheckSpam 后检（腾讯云 TMS / Akismet / Jev / LLM，postSubmit 异步阶段）。
 */
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { Capabilities } from "../ports/capabilities";
import type { CommentDoc, ConfigData, Database } from "../ports/database";
import type { RequestLogger } from "../utils/logger";
// lib-loader 静态导入即可（惰性在它内部完成，见其头注释「消费方约定」）
import { httpGet, httpPost } from "../utils/http";
import {
  getAkismetClient,
  getFormData,
  getGenerateText,
  getHtmlToText,
  getTencentcloudTms,
} from "../utils/lib-loader";
import { GT } from "../ports/database";
import { equalsMail } from "./comment-dto";

/**
 * 预垃圾评论检测；长度限制按 HTML 转换后的文本计算。
 * @param comment 待检评论字段
 * @param config 全量配置
 * @param logger 请求日志
 * @returns 是否标记为垃圾（MANUAL_REVIEW / 违禁词）
 */
export async function preCheckSpam(
  comment: { comment: string; nick: string; link?: string; mail?: string },
  config: ConfigData,
  logger: RequestLogger,
): Promise<boolean> {
  // 长度限制
  let limitLength = parseInt(String(config.LIMIT_LENGTH ?? ""));
  if (Number.isNaN(limitLength)) limitLength = 500;
  if (limitLength) {
    if (comment.comment.length > limitLength * 10) {
      throw new Error("评论内容过长");
    }
    // 与前端基于原始 Markdown 的口径有差异
    // 特殊构造的 HTML 可绕过 htmlToText 的输出，暂定 HTML 长度限制为文本长度十倍，不增加配置项
    // 根本原因还是提交 HTML 的模式本身不够安全
    const htmlToText = await getHtmlToText({ forWordCount: true });
    if (htmlToText(comment.comment).length > limitLength) {
      throw new Error("评论内容过长");
    }
  }
  if (config.BLOCKED_WORDS) {
    const commentLowerCase = comment.comment.toLowerCase();
    const nickLowerCase = comment.nick.toLowerCase();
    for (const blockedWord of String(config.BLOCKED_WORDS).split(",")) {
      const blockedWordLowerCase = blockedWord.trim().toLowerCase();
      if (
        commentLowerCase.indexOf(blockedWordLowerCase) !== -1 ||
        nickLowerCase.indexOf(blockedWordLowerCase) !== -1
      ) {
        throw new Error("包含屏蔽词");
      }
    }
  }
  if (config.AKISMET_KEY === "MANUAL_REVIEW") {
    // 人工审核
    logger.info("已使用人工审核模式，评论审核后才会发表~");
    return true;
  } else if (config.FORBIDDEN_WORDS) {
    // 违禁词检测
    const commentLowerCase = comment.comment.toLowerCase();
    const nickLowerCase = comment.nick.toLowerCase();
    const linkLowerCase = (comment.link || "").toLowerCase();
    const mailLowerCase = (comment.mail || "").toLowerCase();
    for (const forbiddenWord of String(config.FORBIDDEN_WORDS).replace(/,+$/, "").split(",")) {
      const forbiddenWordLowerCase = forbiddenWord.trim().toLowerCase();
      if (
        commentLowerCase.indexOf(forbiddenWordLowerCase) !== -1 ||
        nickLowerCase.indexOf(forbiddenWordLowerCase) !== -1 ||
        linkLowerCase.indexOf(forbiddenWordLowerCase) !== -1 ||
        mailLowerCase.indexOf(forbiddenWordLowerCase) !== -1
      ) {
        logger.warn("包含违禁词，直接标记为垃圾评论~");
        return true;
      }
    }
  }
  return false;
}

/**
 * Turnstile 验证码检测（1.x checkTurnstileCaptcha 对齐）。
 * @param params 验证参数
 */
export async function checkTurnstileCaptcha(params: {
  caps: Capabilities;
  ip: string;
  turnstileToken: string;
  turnstileTokenSecretKey: string;
}): Promise<void> {
  try {
    const FormData = await getFormData(params.caps);
    const formData = new FormData();
    formData.append("secret", params.turnstileTokenSecretKey);
    formData.append("response", params.turnstileToken);
    formData.append("remoteip", params.ip);
    const response = await httpPost(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      formData,
      {
        headers: (formData as unknown as { getHeaders(): Record<string, string> }).getHeaders(),
      },
    );
    const data = response.data as { success?: boolean };
    if (!data.success) throw new Error("验证码错误");
  } catch (e) {
    throw new Error(`验证码检测失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Geetest v4 验证码检测（1.x checkGeeTestCaptcha 对齐：HMAC-SHA256 签名）。
 * @param params 验证参数
 */
export async function checkGeeTestCaptcha(params: {
  geeTestCaptchaId: string;
  geeTestCaptchaKey: string;
  geeTestLotNumber: string;
  geeTestCaptchaOutput: string;
  geeTestPassToken: string;
  geeTestGenTime: string;
}): Promise<void> {
  try {
    const signToken = createHmac("sha256", params.geeTestCaptchaKey)
      .update(params.geeTestLotNumber)
      .digest("hex");
    const search = new URLSearchParams({
      lot_number: params.geeTestLotNumber,
      captcha_output: params.geeTestCaptchaOutput,
      pass_token: params.geeTestPassToken,
      gen_time: params.geeTestGenTime,
      sign_token: signToken,
    });
    const url = `https://gcaptcha4.geetest.com/validate?captcha_id=${params.geeTestCaptchaId}`;
    const response = await httpPost(url, search.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    const data = response.data as { result?: string; reason?: string; msg?: string };
    if (data.result !== "success") {
      throw new Error(data.reason || data.msg || "验证码错误");
    }
  } catch (e) {
    throw new Error(`极验验证码检测失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Cap 验证码检测（内嵌 validateToken 或外部 Standalone siteverify，1.x 对齐）。
 * @param params 验证参数（cap 为内嵌 Cap 实例）
 * @param validateToken 内嵌 Cap 的 token 校验函数
 */
export async function checkCapCaptcha(
  params: {
    capToken: string;
    capSecretKey?: string;
    capApiEndpoint?: string;
    cap?: unknown;
  },
  validateToken?: (cap: unknown, token: string) => Promise<boolean>,
): Promise<void> {
  try {
    // 内嵌 Cap：直接 validateToken，无需外部 Standalone
    if (params.cap) {
      if (!validateToken) throw new Error("内嵌 Cap 未初始化");
      const ok = await validateToken(params.cap, params.capToken);
      if (!ok) throw new Error("验证码错误");
      return;
    }
    // 外部 Cap Standalone：HTTP siteverify
    const endpoint = (params.capApiEndpoint ?? "").replace(/\/$/, "");
    const response = await httpPost(
      `${endpoint}/siteverify`,
      { secret: params.capSecretKey, response: params.capToken },
      { headers: { "Content-Type": "application/json" } },
    );
    const data = response.data as { success?: boolean; error?: string };
    if (!data.success) throw new Error(data.error || "验证码错误");
  } catch (e) {
    throw new Error(`Cap验证码检测失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * 发表频率限制（1.x limitFilter 对齐：单 IP 与全站 10 分钟窗口计数）。
 * @param options 限流入参
 */
export async function limitFilter(options: {
  db: Database;
  config: ConfigData;
  ip: string;
}): Promise<void> {
  const { db, config, ip } = options;
  // 限制每个 IP 每 10 分钟发表的评论数量
  let limitPerMinute = parseInt(String(config.LIMIT_PER_MINUTE ?? ""));
  if (Number.isNaN(limitPerMinute)) limitPerMinute = 10;
  if (limitPerMinute) {
    const count = await db.countComments({
      ip,
      created: { [GT]: Date.now() - 600000 },
    });
    if (count > limitPerMinute) {
      throw new Error("发言频率过高");
    }
  }
  // 限制所有 IP 每 10 分钟发表的评论数量
  let limitPerMinuteAll = parseInt(String(config.LIMIT_PER_MINUTE_ALL ?? ""));
  if (Number.isNaN(limitPerMinuteAll)) limitPerMinuteAll = 10;
  if (limitPerMinuteAll) {
    const count = await db.countComments({
      created: { [GT]: Date.now() - 600000 },
    });
    if (count > limitPerMinuteAll) {
      throw new Error("评论太火爆啦 >_< 请稍后再试");
    }
  }
}

/**
 * 提取模型返回中的 JSON 片段（1.x extractJson 对齐）。
 * @param rawText 模型原始返回
 * @returns JSON 片段
 */
function extractJson(rawText: string): string {
  if (!rawText) return "";
  const trimmed = rawText.trim();
  const match = trimmed.match(/\{[\s\S]*\}/);
  return match ? match[0] : trimmed;
}

/**
 * 修复模型返回 JSON 的尾逗号（1.x repairJson 对齐）。
 * @param jsonStr JSON 片段
 * @returns 修复后文本
 */
function repairJson(jsonStr: string): string {
  if (!jsonStr) return "";
  return jsonStr.trim().replace(/,\s*([}\]])/g, "$1");
}

/**
 * 构建垃圾判定消息（1.x buildMessages 对齐：system 指令 + user 评论数据 + 重试错误）。
 * @param commentData 评论数据
 * @param errorMsg 上次校验错误（重试用）
 * @param customPrompt 管理员自定义指令
 * @returns messages 数组
 */
function buildMessages(
  commentData: { comment?: string; nick?: string; link?: string },
  errorMsg = "",
  customPrompt = "",
): Array<{ role: string; content: string }> {
  const systemContent =
    customPrompt ||
    `You are a blog comment moderation assistant. Analyze ALL fields below and determine if this submission is spam or ham.

Spam includes ANY of the following in ANY field:
- Commercial ads, promotions, or buying/selling offers (e.g., "代开发票", "加微信", "兼职", "办证", "AI中转站").
- Special case: If the comment text is harmless, but the nickname is suspicious (e.g., contains ads or promotions) AND a website link is provided, treat it as SPAM.
- Meaningless gibberish or spammy repetition (e.g., "顶顶顶", "111111", "asdfgh", "好" repeated).
- Abusive language, insults, or offensive Chinese slang.
- Suspicious links or SEO spam in the website field.
- Bot-like automated greetings.

Ham includes:
- Genuine questions, constructive feedback, technical discussions, or normal greetings in Chinese/English.

Strictly follow these rules:
1. If ANY field contains spam content, output exactly {"spam": true}.
2. If ALL fields are legitimate, output exactly {"spam": false}.
3. Do not include any explanations, introduction, punctuation, or extra spaces. Output only the JSON object.

Your response MUST be a single valid JSON object, like:
{"spam": true} or {"spam": false}`;

  let userContent = `Comment: ${commentData.comment}
Nickname: ${commentData.nick || ""}
Website: ${commentData.link || ""}`;

  if (errorMsg) {
    userContent += `\n\n[ERROR FROM PREVIOUS ATTEMPT]: Your last response failed verification with error: "${errorMsg}". Please correct your output format and make sure to return exactly valid JSON.`;
  }

  return [
    { role: "system", content: systemContent },
    { role: "user", content: userContent },
  ];
}

/** VPNDETECTION_TYPES 的取值 → 接口返回字段 */
const VPNDETECTION_FLAGS: Record<string, string> = { vpn: "is_vpn", tor: "is_tor" };

/**
 * 判断 IPv4 四段地址是否属于非公网 / 保留 / 特殊用途网段。
 * @param a 第 1 段（0–255）
 * @param b 第 2 段（0–255）
 * @param c 第 3 段（0–255）
 * @returns 是否非公网地址
 */
function isNonPublicIpv4Octets(a: number, b: number, c: number): boolean {
  return (
    a === 0 || // 0.0.0.0/8 本网络
    a === 10 || // 10.0.0.0/8 内网
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    a === 127 || // 127.0.0.0/8 回环
    (a === 169 && b === 254) || // 169.254.0.0/16 链路本地
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 内网
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24 协议分配、192.0.2.0/24 TEST-NET-1
    (a === 192 && b === 168) || // 192.168.0.0/16 内网
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 基准测试
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 TEST-NET-3
    a >= 224 // 224.0.0.0/4 组播、240.0.0.0/4 保留、255.255.255.255 广播
  );
}

/**
 * 将合法 IPv6 字符串展开为 8 个 16 位整数段。
 * @param ip 经 `isIP()` 校验为 6 的 IPv6 地址
 * @returns 8 个 16 位整数段；异常格式返回 null
 */
function expandIpv6(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").map((h) => parseInt(h, 16)) : [];
  const right =
    halves.length === 2 && halves[1] ? halves[1].split(":").map((h) => parseInt(h, 16)) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * 判断 IP 是否为非法、本机、内网或保留 / 特殊用途地址（避免向外发送）。
 * @param ip 已剥离 `::ffff:` 前缀的 IP 字符串
 * @returns 是否应跳过外部查询
 */
function isNonPublicIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return isNonPublicIpv4Octets(a, b, c);
  }
  if (version !== 6) return true;
  const g = expandIpv6(ip);
  if (!g) return true;
  const zeroPrefix5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // ::/96（含未指定 :: 与回环 ::1）
  if (zeroPrefix5 && g[5] === 0) return true;
  // ::ffff:0:0/96（IPv4 映射地址）按内嵌 IPv4 规则判断
  if (zeroPrefix5 && g[5] === 0xffff) {
    return isNonPublicIpv4Octets((g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff);
  }
  // 64:ff9b::/96 与 64:ff9b:1::/48（NAT64）
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
    if (g[2] === 1) return true;
  }
  // 100::/64（丢弃前缀）
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // 2001:db8::/32（文档保留）
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  // fc00::/7（唯一本地地址）
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10（链路本地）
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // ff00::/8（组播）
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

/**
 * VPN / Tor 检测（VPNDetection）。
 *
 * 只发送评论者的 IP 地址；本机、内网及保留地址不查询。
 * @param comment 评论数据
 * @param config 全量配置
 * @returns 是否通过 VPN 或 Tor 发布；请求失败时抛错，由 postCheckSpam 统一降级为 undefined
 */
async function checkByVpnDetection(comment: CommentDoc, config: ConfigData): Promise<boolean> {
  const ip = String(comment.ip || "").replace(/^::ffff:(?=\d+\.)/i, "");
  if (isNonPublicIp(ip)) {
    return false;
  }
  const { data } = await httpGet<Record<string, unknown>>(`https://api.vpndetection.io/${ip}`, {
    headers: {
      Authorization: `Bearer ${String(config.VPNDETECTION_KEY)}`,
      "User-Agent": "twikoo-vpndetection",
    },
    timeout: 5000,
  });
  // 接口异常返回 200 + null/非对象时按未知处理，避免读取属性抛 TypeError
  if (!data || typeof data !== "object") {
    return false;
  }
  // 返回中没有的字段视为未知，不判定为垃圾
  return String(config.VPNDETECTION_TYPES || "vpn,tor")
    .split(",")
    .some((type) => data[VPNDETECTION_FLAGS[type.trim().toLowerCase()]] === true);
}

/**
 * IP2Location.io 的 VPNDETECTION_TYPES 取值 → proxy 对象中的字段
 */
const IP2LOCATIONIO_FLAGS: Record<string, string> = { vpn: "is_vpn", tor: "is_tor" };

/**
 * 判断当前是否选用 IP2Location.io 作为 VPN / Tor 检测来源。
 * @param config 全量配置
 * @returns VPN_CHECK_PROVIDER 为 ip2locationio（忽略大小写与首尾空格）时为 true
 */
function useIp2LocationIo(config: ConfigData): boolean {
  return (
    String(config.VPN_CHECK_PROVIDER || "")
      .trim()
      .toLowerCase() === "ip2locationio"
  );
}

/**
 * VPN / Tor 检测（IP2Location.io）。
 *
 * 只发送评论者的 IP 地址；本机、内网及保留地址不查询。API Key 可选，配置后通过
 * Authorization 请求头发送，不放在 URL 中。
 * @param comment 评论数据
 * @param config 全量配置
 * @param logger 请求日志
 * @returns 是否通过 VPN、Tor 或代理发布；请求失败时抛错，由 postCheckSpam 统一降级
 */
async function checkByIp2LocationIo(
  comment: CommentDoc,
  config: ConfigData,
  logger: RequestLogger,
): Promise<boolean> {
  const ip = String(comment.ip || "").replace(/^::ffff:(?=\d+\.)/i, "");
  if (isNonPublicIp(ip)) {
    return false;
  }
  const headers: Record<string, string> = { "User-Agent": "twikoo-ip2locationio" };
  const key = String(config.IP2LOCATION_IO_API_KEY || "").trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  const { data } = await httpGet<Record<string, unknown>>("https://api.ip2location.io/", {
    params: { ip, format: "json" },
    headers,
    timeout: 5000,
  });
  // 接口异常返回 200 + null/非对象，或返回错误对象时按未知处理，不判定为垃圾
  if (!data || typeof data !== "object" || data.error) {
    if (data && typeof data === "object" && data.error) {
      let details =
        typeof data.error === "string" ? data.error : (JSON.stringify(data.error) ?? "");
      if (key) {
        // 接口错误信息中可能带有 Key，记录前一并隐藏
        for (const secret of new Set([key, JSON.stringify(key).slice(1, -1)])) {
          details = details.split(secret).join("[REDACTED]");
        }
      }
      logger.warn("IP2Location.io 返回错误：", details);
    }
    return false;
  }
  const types = String(config.VPNDETECTION_TYPES || "vpn,tor")
    .split(",")
    .map((type) => type.trim().toLowerCase());
  const proxy = data.proxy;
  // 付费套餐返回 proxy 对象时，按 VPNDETECTION_TYPES 判断 is_vpn / is_tor
  if (proxy && typeof proxy === "object") {
    const flags = proxy as Record<string, unknown>;
    return types.some((type) => flags[IP2LOCATIONIO_FLAGS[type]] === true);
  }
  // 无 Key 或免费 Key 只返回 is_proxy，无法区分 VPN、Tor 与其他代理，因此 is_proxy 为 true 即标记
  return data.is_proxy === true;
}

/**
 * Jev 垃圾检测（System One noul 概率判定）。
 *
 * 使用固定问题让 Jev 判断整条评论是否为垃圾内容；state 同时包含正文、昵称和网址，
 * 避免「正文正常但昵称/网址是推广」这类软广告漏判。
 *
 * @param comment 评论数据
 * @param config 全量配置
 * @param logger 请求日志
 * @returns 是否垃圾；响应格式异常时抛错，由 postCheckSpam 统一降级为 undefined
 */
async function checkByJev(
  comment: CommentDoc,
  config: ConfigData,
  logger: RequestLogger,
): Promise<boolean> {
  const endpoint = String(config.JEV_API_ENDPOINT || "https://api.typesafe.ai/v1/systemone");
  const model = String(config.JEV_MODEL || "jev-latest");
  const configuredThreshold = Number(config.JEV_SPAM_THRESHOLD);
  const threshold =
    config.JEV_SPAM_THRESHOLD !== undefined &&
    config.JEV_SPAM_THRESHOLD !== "" &&
    Number.isFinite(configuredThreshold) &&
    configuredThreshold >= 0 &&
    configuredThreshold <= 1
      ? configuredThreshold
      : 0.85;

  const response = await httpPost<{
    model?: string;
    answers?: {
      spam?: {
        type?: string;
        noul?: number;
      };
    };
  }>(
    endpoint,
    {
      model,
      state: {
        comment: comment.comment || "",
        nickname: comment.nick || "",
        website: comment.link || "",
      },
      questions: {
        spam: {
          type: "noul",
          instructions: `
Is this submission spam for a personal blog?

Evaluate the comment text, nickname, and website together.

Treat the submission as spam when it contains or represents:
- Unsolicited commercial advertisements or promotions.
- SEO spam, link-building spam, marketing, or lead-generation services.
- Scams, gambling, adult services, or financial promotions.
- Meaningless repetitive content or automated promotional greetings.
- Generic praise, thanks, or greetings when the nickname or website clearly represents a commercial, SEO, marketing, or promotional service.

Important:
- A harmless-looking comment does not make the submission legitimate if the nickname or website is primarily being used for promotion.
- Do not judge only the comment text. Consider nickname and website as equally important signals.
- Do not penalize genuine personal blogs, developer websites, project pages, or personal homepages when the comment contains relevant, substantive discussion or normal community interaction.

Treat genuine questions, technical discussions, constructive feedback, relevant experience sharing, and normal greetings from ordinary users as not spam.
`.trim(),
        },
      },
    },
    {
      headers: {
        Authorization: `Bearer ${String(config.JEV_API_KEY)}`,
        "Content-Type": "application/json",
      },
      timeout: 30000,
    },
  );

  const score = response.data?.answers?.spam?.noul;
  if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) {
    throw new Error("Jev 返回格式不合法：缺少 answers.spam.noul");
  }

  const isSpam = score >= threshold;
  logger.info(
    `Jev 判定为 ${isSpam ? "SPAM" : "HAM"} (score=${score.toFixed(4)}, threshold=${threshold}, model="${response.data.model || model}")`,
  );
  return isSpam;
}

/**
 * 日志中模型原始返回的最大保留长度（超出截断），避免一次性返回整篇长文撑爆日志。
 */
const LLM_RAW_TEXT_LOG_LIMIT = 500;

/**
 * 解析自定义请求体文本（抽出独立函数便于单测与告警）。
 * @param rawText 配置原文
 * @returns JSON 对象；空串返回空对象，非法 JSON 或非对象返回 null
 */
function parseRequestExtraFields(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 构建 LLM 请求参数：固定传输配置 + 请求体合并钩子（自定义字段仅覆盖最终 JSON 请求体）。
 * @param config 全量配置
 * @param messages 对话消息
 * @param logger 请求日志（告警用）
 * @returns generateText 入参
 */
function buildLLMOptions(
  config: ConfigData,
  messages: Array<{ role: string; content: string }>,
  logger: RequestLogger,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    apiKey: config.LLM_API_KEY,
    baseURL: config.LLM_API_ENDPOINT || "https://api.deepseek.com/v1",
    model: config.LLM_MODEL || "deepseek-chat",
    responseFormat: { type: "json_object" },
    messages,
  };
  const rawExtra = String(config.LLM_REQUEST_EXTRA_JSON ?? "");
  const extra = parseRequestExtraFields(rawExtra);
  if (extra === null) {
    logger.warn("LLM_REQUEST_EXTRA_JSON 不是合法的 JSON 对象，已忽略该配置");
    return options;
  }
  // 传输层字段既不能成为 SDK 选项，也不发送给远端；兼容大小写及下划线别名。
  const transportKeys = new Set([
    "apikey",
    "baseurl",
    "endpoint",
    "url",
    "authorization",
    "headers",
    "fetch",
    "abortsignal",
    "signal",
    "timeout",
    "method",
    "redirect",
    "credentials",
  ]);
  const bodyExtra = Object.fromEntries(
    Object.entries(extra).filter(([key]) => {
      const allowed = !transportKeys.has(key.replace(/_/g, "").toLowerCase());
      if (!allowed) logger.warn(`LLM_REQUEST_EXTRA_JSON 中的传输层字段 ${key} 已忽略`);
      return allowed;
    }),
  );
  if (Object.keys(bodyExtra).length) {
    /** 在 SDK 完成序列化后仅合并请求体，不改变 URL、鉴权、请求头或超时信号 */
    options.fetch = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("LLM SDK 请求体不是 JSON 字符串");
      const body = JSON.parse(init.body) as Record<string, unknown>;
      return globalThis.fetch(input, {
        ...init,
        body: JSON.stringify({ ...body, ...bodyExtra }),
      });
    };
  }
  return options;
}

/**
 * LLM 垃圾检测（1.x checkByLLM 对齐：重试 + JSON 校验 + 失败放行兜底）。
 * @param comment 评论数据
 * @param config 全量配置
 * @param caps 平台能力声明（ai）
 * @param logger 请求日志
 * @returns 是否垃圾；历经重试仍失败时放行（false）
 */
async function checkByLLM(
  comment: CommentDoc,
  config: ConfigData,
  caps: Capabilities,
  logger: RequestLogger,
): Promise<boolean> {
  const maxRetries = Number(config.LLM_MAX_RETRIES) || 3;
  const configuredTimeout = Number(config.LLM_TIMEOUT);
  const timeout =
    Number.isInteger(configuredTimeout) && configuredTimeout > 0 && configuredTimeout <= 2147483647
      ? configuredTimeout
      : 30000;
  let lastError = "";
  let generateText: ((options: unknown) => Promise<{ text?: string }>) | null = null;
  void caps;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      if (!generateText) {
        // @xsai/generate-text 为 ai 能力外部依赖：惰性在 lib-loader 内部完成
        generateText = await getGenerateText(caps);
      }
      const messages = buildMessages(comment, lastError, String(config.LLM_SPAM_PROMPT ?? ""));
      const chatCompletion = await generateText?.({
        ...buildLLMOptions(config, messages, logger),
        // 每次尝试创建独立超时信号，且不允许自定义请求体覆盖传输层的超时保护
        abortSignal: AbortSignal.timeout(timeout),
      });
      const rawText = chatCompletion?.text ?? "";
      let parsed: { spam?: unknown };
      try {
        parsed = JSON.parse(repairJson(extractJson(rawText)));
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        logger.warn(
          `LLM 返回校验失败 (尝试第 ${attempt}/${maxRetries} 次)，原始返回：${
            rawText
              ? rawText.length > LLM_RAW_TEXT_LOG_LIMIT
                ? `${rawText.slice(0, LLM_RAW_TEXT_LOG_LIMIT)}…（已截断，共 ${rawText.length} 字符）`
                : rawText
              : "（空）"
          }`,
        );
        continue;
      }
      if (typeof parsed === "object" && parsed !== null && typeof parsed.spam === "boolean") {
        logger.info(`LLM 判定为 ${parsed.spam ? "SPAM" : "HAM"} (第 ${attempt} 次)`);
        return parsed.spam;
      }
      lastError = 'Key "spam" must be a boolean value';
      logger.warn(
        `LLM 返回校验失败 (尝试第 ${attempt}/${maxRetries} 次)，原始返回：${rawText.slice(
          0,
          LLM_RAW_TEXT_LOG_LIMIT,
        )}`,
      );
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      logger.error(`LLM 请求异常 (尝试第 ${attempt}/${maxRetries} 次), 错误: ${lastError}`);
    }
  }
  logger.error(`LLM 垃圾评论检测历经 ${maxRetries} 次尝试均失败，执行终极放行兜底（返回 false）`);
  return false;
}

/**
 * 后垃圾评论检测（1.x postCheckSpam 链路对齐基础上扩展：博主豁免 → 腾讯云 →
 * Akismet → Jev → LLM；异常不阻断主流程）。
 * @param options 检测入参
 * @returns 是否垃圾；无法判定时 undefined（1.x 兼容）
 */
export async function postCheckSpam(options: {
  comment: CommentDoc;
  config: ConfigData;
  caps: Capabilities;
  logger: RequestLogger;
}): Promise<boolean | undefined> {
  const { comment, config, caps, logger } = options;
  if (comment.isSpam) {
    // 预检测没过的，就不再检测了
    logger.verbose("垃圾评论检测结果：", true);
    return true;
  }
  if (equalsMail(config.BLOGGER_EMAIL, comment.mail)) {
    // 博主本人评论，不再检测了
    logger.verbose("垃圾评论检测结果：", false);
    return false;
  }
  let isSpam: boolean | undefined;
  try {
    if (config.QCLOUD_SECRET_ID && config.QCLOUD_SECRET_KEY) {
      // 腾讯云内容安全
      const tencentcloudTms = await getTencentcloudTms(caps);
      const ClientCtor = (
        tencentcloudTms.tms as {
          v20201229: {
            Client: new (options: unknown) => {
              TextModeration(
                p: unknown,
              ): Promise<{ Suggestion?: string; Label?: string; SubLabel?: string }>;
            };
          };
        } as never as {
          v20201229: {
            Client: new (options: unknown) => {
              TextModeration(
                p: unknown,
              ): Promise<{ Suggestion?: string; Label?: string; SubLabel?: string }>;
            };
          };
        }
      ).v20201229.Client;
      const client = new ClientCtor({
        credential: {
          secretId: config.QCLOUD_SECRET_ID,
          secretKey: config.QCLOUD_SECRET_KEY,
        },
        region: "ap-shanghai",
        profile: { httpProfile: { endpoint: "tms.tencentcloudapi.com" } },
      });
      const checkResult = await client.TextModeration({
        // 文档: https://cloud.tencent.com/document/api/1124/51860
        Content: Buffer.from(String(comment.comment ?? ""), "utf8").toString("base64"),
        DataId: comment._id,
        User: { Nickname: comment.nick },
        Device: { IP: comment.ip },
        ...(config.QCLOUD_CMS_BIZTYPE ? { BizType: config.QCLOUD_CMS_BIZTYPE } : {}),
      });
      isSpam = checkResult.Suggestion !== "Pass";
      if (isSpam) {
        logger.warn(
          `腾讯云判定不通过: id="${comment._id}" nick="${comment.nick}" suggestion="${checkResult.Suggestion}" label="${checkResult.Label}" subLabel="${checkResult.SubLabel}"`,
        );
      }
    } else if (config.AKISMET_KEY) {
      // Akismet
      const AkismetClient = await getAkismetClient(caps);
      const akismetClient = new AkismetClient({
        key: config.AKISMET_KEY,
        blog: config.SITE_URL,
      });
      const isValid = await (
        akismetClient as unknown as { verifyKey(): Promise<boolean> }
      ).verifyKey();
      if (!isValid) {
        logger.warn("Akismet key 不可用：", config.AKISMET_KEY);
      } else {
        isSpam = await akismetClient.checkSpam({
          user_ip: comment.ip,
          user_agent: comment.ua,
          permalink: comment.href,
          comment_type: comment.rid ? "reply" : "comment",
          comment_author: comment.nick,
          comment_author_email: comment.mail,
          comment_author_url: comment.link,
          comment_content: comment.comment,
        });
      }
    } else if (config.JEV_API_KEY) {
      // Jev / System One 概率检测
      isSpam = await checkByJev(comment, config, logger);
    } else if (config.LLM_API_KEY) {
      // 大语言模型检测
      isSpam = await checkByLLM(comment, config, caps, logger);
    }
  } catch (err) {
    logger.error("垃圾评论检测异常：", err);
  }
  if (!isSpam && useIp2LocationIo(config)) {
    try {
      // 只看 IP 地址，与上面的内容检测相互独立；即使前者抛错或 Akismet key 无效仍继续筛查
      isSpam = await checkByIp2LocationIo(comment, config, logger);
    } catch (err) {
      logger.error("IP2Location.io 检测异常：", err);
    }
  } else if (!isSpam && config.VPNDETECTION_KEY) {
    try {
      // 只看 IP 地址，与上面的内容检测相互独立；即使前者抛错或 Akismet key 无效仍继续筛查
      isSpam = await checkByVpnDetection(comment, config);
    } catch (err) {
      logger.error("VPNDetection 检测异常：", err);
    }
  }
  logger.verbose("垃圾评论检测结果：", isSpam);
  return isSpam;
}

/**
 * 保存垃圾检测结果（1.x saveSpamCheckResult 对齐：判定为垃圾才回写）。
 * 2.0 差异说明：postSubmit 收到的评论已带 _id（保存阶段回填），按 _id 精确
 * 回写；1.x 按 created 回写是历史形态，行为等价但可能误伤同毫秒文档。
 * @param db 数据库
 * @param comment 评论（携带 _id）
 * @param isSpam 判定结果
 */
export async function saveSpamCheckResult(
  db: Database,
  comment: CommentDoc,
  isSpam: boolean | undefined,
): Promise<void> {
  if (isSpam !== undefined) comment.isSpam = isSpam;
  if (isSpam && comment._id) {
    await db.updateComment(comment._id, {
      isSpam,
      updated: Date.now(),
    });
  }
}
