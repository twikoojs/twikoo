#!/usr/bin/env node
/**
 * npm 发布就绪轮询 gate（作为发布后、Docker / SEA 收尾步骤的前置条件）。
 *
 * 用法：
 *   node scripts/verify-npm.mjs <version> <npm-tag>
 *
 * 单阶段发布：一次性校验全部发布包（不再有批次参数）。
 *
 * 校验**两件事**，任一未满足都继续等：
 *   ① 版本在指定 dist-tag 下可见（`npm view` 能查到该版本号）；
 *   ② 该版本的 tarball 已可下载（HEAD 该 `dist.tarball` 得 200）。
 *
 * 为什么必须查 ②：npm 的「版本可见」与「tarball 可下载」是 CDN 上两个独立对象，
 * 传播不同步，只查 ① 的 gate 对「元数据已可见、tarball 仍 404」这类失败**零防御**。
 * 实测证据（连续两次踩中）：
 *   - 2.0.18：`@twikoojs/common@2.0.18` 于 10:26:42 发布，gate 10:27:55 判定
 *     「全部 10 个包已可见」，Docker 10:28:24 跑 `npm install tkserver@2.0.18`
 *     仍报 `404 Not Found - GET .../common-2.0.18.tgz`；
 *   - 2.0.19：common 于 03:34:44 发布，gate 03:37:41 判定可见（比发布晚 3m33s），
 *     Docker 03:38:09 拉同一 tarball 依旧 404。
 * 两次都由人工 `gh run rerun --failed` 救回。且 npm 对 4xx **不重试**（只重试网络错误 /
 * 5xx / 429），Dockerfile 里是裸 `RUN npm install`，所以一次边缘未命中就是硬失败。
 *
 * 用 HEAD 而非 GET：只需状态码，不必拉包体。实测 10 个包全量探测约 18s
 * （`size_download=0`），相对动辄数分钟的等待可忽略。少数镜像不支持 HEAD（405 / 501）
 * 时退化为 `Range: bytes=0-0` 的范围请求，实测 npm 官方源对 HEAD 与范围请求分别返回
 * 200 / 206。
 *
 * 轮询参数：超时 3600s（1 小时）、间隔 15s。
 * 任一包在超时后仍不可用 → exit 1（fail loudly）。
 *
 * 为什么是 1 小时：发布成功后 npm 还可能出现「版本存在但不可见」的中间态 ——
 * 自动审查（包页显示 `Validating`，即在跑恶意代码扫描）或暂存队列；
 * 审查耗时不可控，且它跑完版本就会自动放出来，等待是**唯一**能救回收尾步骤的办法。
 * 2026-09-28 的 2.0.10 就踩在这上面：`@twikoojs/edgeone-makers` 是个 7.4 MB
 * 单文件包（内联了完整实现），原 600s 超时先到 → gate 判失败 →
 * Docker / SEA / 文档站后端重建三个收尾 job 全被跳过；而该版本在发版后 30 分钟
 * 仍停在 `Validating`，所以超时定到 1 小时。
 *
 * 超时按**墙钟**计（早先用「累计 sleep 秒数」计数，每轮还要跑 N 次 `npm view`，
 * 实际等待时长会比配置值长一半左右，配置值与体感对不上）。
 */
import { execFileSync } from "node:child_process";
import { PUBLISH_PACKAGES } from "./release-packages.mjs";

/**
 * 读取正整数环境变量。
 *
 * 非法值（负数 / 0 / 小数 / 非数字）**直接退出并说明原因**，而不是静默回落默认值：
 * 这三个参数决定 gate 的等待时长，配错时的表现极具误导性 —— 例如
 * `VERIFY_PROBE_TIMEOUT=-1` 会让每次探测只剩 1ms 超时、必然判未就绪，
 * gate 于是「一切正常地」空等满一小时才失败，日志里看不出是配置问题。
 *
 * `AbortSignal.timeout()` 对负数 / 非整数会抛 `RangeError`，若不在此拦截，
 * 异常路径还会绕过轮询逻辑直接终止脚本。
 *
 * @param name 环境变量名
 * @param fallback 未设置时使用的默认值
 * @returns 校验通过的正整数
 */
function positiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    console.error(`✗ 环境变量 ${name} 必须是正整数，当前为 ${JSON.stringify(raw)}`);
    process.exit(1);
  }
  return value;
}

/** 轮询总超时（秒，墙钟） */
const TIMEOUT = positiveIntEnv("VERIFY_TIMEOUT", 3600);

/** 轮询间隔（秒） */
const INTERVAL = positiveIntEnv("VERIFY_INTERVAL", 15);

/** 单次 tarball 探测的超时（秒）；只发 HEAD，正常在 1s 内返回 */
const PROBE_TIMEOUT = positiveIntEnv("VERIFY_PROBE_TIMEOUT", 30);

/** npm registry（CI 固定官方源） */
const REGISTRY = process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";

/**
 * Windows 下 npm 是 `npm.cmd`，`execFileSync("npm", …)` 会 ENOENT 导致所有包恒判为
 * 「不可见」（gate 退化为必然超时）。故在 Windows 上经 shell 执行。
 */
const NPM_EXEC_OPTIONS = {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.platform === "win32",
};

/**
 * 查询包在指定 dist-tag 下的版本号与 tarball 地址。
 *
 * 一次调用取两个字段：`npm view` 每个包要走一次 registry 请求，分两次查会白白多一倍往返。
 * 取不到（未发布 / 仍在审查 / 网络错误）时两个字段都返回空串，交由调用方按「未就绪」处理。
 *
 * @param name 包名
 * @param tag dist-tag（beta / latest）
 * @returns 版本号与 tarball 地址（查不到时均为空串）
 */
function resolveTarget(name, tag) {
  try {
    const out = execFileSync(
      "npm",
      ["view", `${name}@${tag}`, "version", "dist.tarball", "--json", `--registry=${REGISTRY}`],
      NPM_EXEC_OPTIONS,
    );
    /** 单字段查询时 npm 输出标量而非对象；本脚本恒查两字段，此处仅为防御 */
    const parsed = JSON.parse(out);
    if (typeof parsed === "string") return { version: parsed, tarball: "" };
    return {
      version: typeof parsed.version === "string" ? parsed.version : "",
      tarball: typeof parsed["dist.tarball"] === "string" ? parsed["dist.tarball"] : "",
    };
  } catch {
    return { version: "", tarball: "" };
  }
}

/**
 * 探测 tarball 是否已可下载（HEAD，不取包体）。
 *
 * 判定口径：200（HEAD 命中）或 206（范围请求命中）均视为就绪；404 是「还没传播到位」，
 * 其余状态码与网络异常一律视为未就绪 —— gate 是「等它好」而不是「判它坏」，
 * 除超时外不应因单轮探测异常提前失败。
 *
 * 刻意**接受**回退探测返回 200：若某镜像忽略 `Range` 而回整个包体，说明 tarball
 * 确实存在且可下载，200 是合法的「就绪」信号。若按「必须是 206 才算命中」处理，
 * 这类源上 gate 会永远等不到成功 —— 把洁癖置于正确性之上反而制造新故障。
 * 为此发出的包体一律 `body.cancel()` 立即丢弃：只校验状态码，不读内容，
 * 既避免无谓传输，也防止响应体一直占着连接不放。
 *
 * @param url tarball 地址（空串直接判未就绪）
 * @param timeoutMs 本次探测的超时上限（毫秒）；由调用方按剩余全局时间收窄，
 *   避免临近截止时单次探测把整体墙钟拖过配置值
 * @returns 是否可下载
 */
async function tarballReady(url, timeoutMs = PROBE_TIMEOUT * 1000) {
  if (!url) return false;
  const options = { signal: AbortSignal.timeout(Math.max(1, timeoutMs)) };
  try {
    const res = await fetch(url, { ...options, method: "HEAD" });
    /** HEAD 不应有响应体；防御性地立即丢弃 */
    await res.body?.cancel().catch(() => {});
    if (res.status === 200 || res.status === 206) return true;
    // 少数镜像 / 代理不实现 HEAD：退化为只取首字节的范围请求
    if (res.status === 405 || res.status === 501) {
      const ranged = await fetch(url, { ...options, headers: { Range: "bytes=0-0" } });
      /** 服务端可能忽略 Range 回整个包体：只认状态码，内容立刻丢弃 */
      await ranged.body?.cancel().catch(() => {});
      return ranged.status === 200 || ranged.status === 206;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 休眠。
 * @param seconds 秒数
 * @returns Promise
 */
function sleep(seconds) {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

/**
 * 秒数格式化为 `Xm00s` / `Xs`。
 * 要盯一小时的等待，日志里得能一眼看出已经等了多久。
 * @param seconds 秒数
 * @returns 可读时长
 */
function fmt(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

const [, , version, tag] = process.argv;
if (!version || !tag) {
  console.error("usage: node scripts/verify-npm.mjs <version> <npm-tag>");
  process.exit(1);
}

/** 校验范围：全部发布包 */
const targets = PUBLISH_PACKAGES;
console.log(
  `等待 ${targets.length} 个包在 npm 上可发布（version=${version}, tag=${tag}，` +
    `需版本可见且 tarball 可下载，超时 ${fmt(TIMEOUT)}）…`,
);

/** 墙钟起点与截止时刻 */
const startedAt = Date.now();
const deadline = startedAt + TIMEOUT * 1000;
while (Date.now() < deadline) {
  /** 先同步把版本号与 tarball 地址查齐（execFileSync 本就串行），再并发探 tarball */
  const resolved = targets.map(({ name }) => ({ name, ...resolveTarget(name, tag) }));
  const versionOk = resolved.filter((item) => item.version === version);
  const missingVersion = resolved
    .filter((item) => item.version !== version)
    .map((item) => item.name);
  /**
   * 探测超时按**剩余全局时间**收窄：临近截止时若仍允许跑满 PROBE_TIMEOUT，
   * 单轮就能把整体墙钟拖过配置值（超时按墙钟计是本脚本的既定语义，见文件头）。
   */
  const probeBudget = Math.min(PROBE_TIMEOUT * 1000, deadline - Date.now());
  const probes = await Promise.all(
    versionOk.map(async (item) => ({
      name: item.name,
      ready: await tarballReady(item.tarball, probeBudget),
    })),
  );
  const missingTarball = probes.filter((item) => !item.ready).map((item) => item.name);

  if (missingVersion.length === 0 && missingTarball.length === 0) {
    console.log(
      `✓ 全部 ${targets.length} 个包已可发布（${tag} = ${version}，tarball 均可下载，` +
        `耗时 ${fmt((Date.now() - startedAt) / 1000)}）`,
    );
    process.exit(0);
  }

  const elapsed = (Date.now() - startedAt) / 1000;
  const remain = (deadline - Date.now()) / 1000;
  const pending = [
    missingVersion.length > 0 ? `版本未可见：${missingVersion.join(", ")}` : "",
    missingTarball.length > 0 ? `tarball 未就绪：${missingTarball.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("；");
  console.log(`  ⏳ 已等 ${fmt(elapsed)} / 剩余 ${fmt(remain)}，${pending}`);
  /** 休眠同样按剩余时间截断，不在截止后多睡一个完整 INTERVAL */
  const sleepBudget = Math.min(INTERVAL * 1000, deadline - Date.now());
  if (sleepBudget > 0) await sleep(sleepBudget / 1000);
}

console.error(`✗ 超时 ${fmt(TIMEOUT)} 后仍有包不可用：${version} / tag=${tag}`);
process.exit(1);
