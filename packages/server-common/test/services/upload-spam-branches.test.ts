/**
 * 上传图床分发 + 垃圾后检分支测试（覆盖率补齐 III）。
 */
import { describe, expect, it, vi } from "vitest";
import { uploadImage } from "../../src/services/upload";
import { postCheckSpam } from "../../src/services/spam";
import { setLibImporter } from "../../src/utils/lib-loader";
import type { Capabilities } from "../../src/ports/capabilities";
import type { ConfigData } from "../../src/ports/database";
import type { RequestLogger } from "../../src/utils/logger";

const caps: Capabilities = {
  mail: true,
  domPurify: true,
  ip2region: true,
  akismet: true,
  tencentTms: true,
  imageUpload: true,
  qqAvatar: true,
  ai: false,
};

const pngBase64 =
  "data:image/png;base64," +
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64");

const noopLogger: RequestLogger = {
  /**
   *
   */
  verbose: () => {},
  /**
   *
   */
  info: () => {},
  /**
   *
   */
  warn: () => {},
  /**
   *
   */
  error: () => {},
  /**
   *
   */
  getText: () => "",
  requestId: "t",
};

/** 注入 axios/form-data 替身（记录请求） */
function installUploadMocks(options: {
  postResponse?: (url: string) => { data: Record<string, unknown> };
  putResponse?: { data: Record<string, unknown> };
}): Array<{ url: string; method: string }> {
  const calls: Array<{ url: string; method: string }> = [];
  setLibImporter(async (specifier) => {
    if (specifier === "form-data") {
      return {
        default: class {
          /** append 记录 */
          append(): void {}
          /** getHeaders 替身 */
          getHeaders(): Record<string, string> {
            return {};
          }
        },
      };
    }
    throw new Error(`unexpected ${specifier}`);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url: String(url), method });
      const data =
        method === "PUT"
          ? options.putResponse?.data
          : (options.postResponse?.(String(url)) ?? { data: {} }).data;
      return new Response(JSON.stringify(data ?? {}), { status: 200 });
    }),
  );
  return calls;
}

describe("图床 provider 分发（services/upload）", () => {
  it("lskypro（自定义 URL）：Bearer 头 + links.url 归一", async () => {
    installUploadMocks({
      /**
       *
       */
      postResponse: () => ({
        data: { status: true, data: { links: { url: "https://cdn.test/f.png" } } },
      }),
    });
    const res = await uploadImage({
      photo: pngBase64,
      config: { IMAGE_CDN: "https://my-lsky.test", IMAGE_CDN_TOKEN: "tok" } as ConfigData,
      caps,
    });
    expect((res.data as { url: string }).url).toBe("https://cdn.test/f.png");
  });

  it("piclist：key 拼接 + result[0] 归一", async () => {
    const calls = installUploadMocks({
      /**
       *
       */
      postResponse: () => ({ data: { success: true, result: ["https://p.test/1.png"] } }),
    });
    const res = await uploadImage({
      photo: pngBase64,
      config: {
        IMAGE_CDN: "piclist",
        IMAGE_CDN_URL: "https://pic.test",
        IMAGE_CDN_TOKEN: "key123",
      } as ConfigData,
      caps,
    });
    expect((res.data as { url: string }).url).toBe("https://p.test/1.png");
    expect(calls[0].url).toContain("https://pic.test/upload?key=key123");
  });

  it("easyimage：code 200 + url 提取", async () => {
    installUploadMocks({
      /**
       *
       */
      postResponse: () => ({
        data: { code: 200, result: "success", url: "https://e.test/1.png", thumb: "t", del: "d" },
      }),
    });
    const res = await uploadImage({
      photo: pngBase64,
      config: {
        IMAGE_CDN: "easyimage",
        IMAGE_CDN_URL: "https://e.test/api",
        IMAGE_CDN_TOKEN: "t",
      } as ConfigData,
      caps,
    });
    expect((res.data as { url: string }).url).toBe("https://e.test/1.png");
  });

  it("chevereto：status_code 200 + image.url", async () => {
    installUploadMocks({
      /**
       *
       */
      postResponse: () => ({
        data: {
          status_code: 200,
          image: { url: "https://c.test/1", thumb: { url: "https://c.test/t" }, delete_url: "d" },
        },
      }),
    });
    const res = await uploadImage({
      photo: pngBase64,
      config: {
        IMAGE_CDN: "chevereto",
        IMAGE_CDN_URL: "https://c.test",
        IMAGE_CDN_TOKEN: "k",
      } as ConfigData,
      caps,
    });
    expect((res.data as { url: string }).url).toBe("https://c.test/1");
  });

  it("s3：SigV4 PUT + CDN URL 回传", async () => {
    const calls = installUploadMocks({ putResponse: { data: {} } });
    const res = await uploadImage({
      photo: pngBase64,
      config: {
        IMAGE_CDN: "s3",
        S3_BUCKET: "bucket",
        S3_ACCESS_KEY_ID: "AKIA",
        S3_SECRET_ACCESS_KEY: "secret",
        S3_REGION: "us-east-1",
        S3_CDN_URL: "https://cdn.test",
      } as ConfigData,
      caps,
    });
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toContain("bucket.s3.us-east-1.amazonaws.com");
    expect((res.data as { url: string }).url).toContain("https://cdn.test/");
  });
});

describe("postCheckSpam 分支（services/spam）", () => {
  it("预检已标记垃圾 → 直接 true 不走外部检测", async () => {
    const result = await postCheckSpam({
      comment: { _id: "x", isSpam: true },
      config: { AKISMET_KEY: "should-not-be-used" },
      caps,
      logger: noopLogger,
    });
    expect(result).toBe(true);
  });

  it("博主邮箱 → false", async () => {
    const result = await postCheckSpam({
      comment: { _id: "x", mail: "me@test.com" },
      config: { BLOGGER_EMAIL: "me@test.com", AKISMET_KEY: "k" },
      caps,
      logger: noopLogger,
    });
    expect(result).toBe(false);
  });

  it("Akismet：verifyKey 失败 → undefined（不判定）", async () => {
    setLibImporter(async (specifier) => {
      expect(specifier).toBe("akismet-api");
      return {
        AkismetClient: class {
          /** verifyKey 替身：key 无效 */
          verifyKey(): Promise<boolean> {
            return Promise.resolve(false);
          }
          /** checkSpam 不会被调用 */
          checkSpam(): Promise<boolean> {
            return Promise.resolve(true);
          }
        },
      };
    });
    const result = await postCheckSpam({
      comment: { _id: "x", mail: "z@t.com" },
      config: { AKISMET_KEY: "bad", SITE_URL: "https://x.test" },
      caps,
      logger: noopLogger,
    });
    expect(result).toBeUndefined();
  });

  it("Akismet：正常检测（spam 判定回传）", async () => {
    setLibImporter(async (specifier) => {
      if (specifier === "akismet-api") {
        return {
          AkismetClient: class {
            /** verifyKey 替身 */
            verifyKey(): Promise<boolean> {
              return Promise.resolve(true);
            }
            /** checkSpam 替身：判定垃圾 */
            checkSpam(): Promise<boolean> {
              return Promise.resolve(true);
            }
          },
        };
      }
      throw new Error(`unexpected ${specifier}`);
    });
    const result = await postCheckSpam({
      comment: { _id: "x", mail: "z@t.com", nick: "n", comment: "c" },
      config: { AKISMET_KEY: "key", SITE_URL: "https://x.test" },
      caps,
      logger: noopLogger,
    });
    expect(result).toBe(true);
  });

  it("Jev：noul 达到阈值 → true，并发送正文/昵称/网址", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "jev-1.13.0",
          answers: { spam: { type: "noul", noul: 0.93 } },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await postCheckSpam({
      comment: {
        _id: "x",
        nick: "SEO Agency",
        link: "https://spam.test",
        comment: "<p>文章写得不错</p>",
      },
      config: {
        JEV_API_KEY: "jv_test",
        JEV_API_ENDPOINT: "https://api.test/v1/systemone",
        JEV_MODEL: "jev-1.13.0",
        JEV_SPAM_THRESHOLD: "0.9",
      },
      caps,
      logger: noopLogger,
    });

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.test/v1/systemone");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer jv_test",
      "Content-Type": "application/json",
    });
    const body = JSON.parse(String(init.body)) as {
      model: string;
      state: { comment: string; nickname: string; website: string };
      questions: { spam: { type: string } };
    };
    expect(body.model).toBe("jev-1.13.0");
    expect(body.state).toEqual({
      comment: "<p>文章写得不错</p>",
      nickname: "SEO Agency",
      website: "https://spam.test",
    });
    expect(body.questions.spam.type).toBe("noul");
  });

  it("Jev：noul 低于阈值 → false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: { spam: { type: "noul", noul: 0.42 } },
          }),
          { status: 200 },
        );
      }),
    );

    const result = await postCheckSpam({
      comment: { _id: "x", nick: "reader", comment: "谢谢分享" },
      config: { JEV_API_KEY: "jv_test", JEV_SPAM_THRESHOLD: "0.8" },
      caps,
      logger: noopLogger,
    });

    expect(result).toBe(false);
  });

  it("Jev：同时配置 LLM 时优先使用 Jev", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "jev-1.13.0",
          answers: { spam: { type: "noul", noul: 0.99 } },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await postCheckSpam({
      comment: { _id: "x", nick: "SEO", comment: "buy now" },
      config: { JEV_API_KEY: "jv_test", LLM_API_KEY: "llm_test" },
      caps,
      logger: noopLogger,
    });

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("Jev：返回格式异常 → undefined（失败放行）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify({ answers: { spam: { type: "noul" } } }), {
          status: 200,
        });
      }),
    );

    const result = await postCheckSpam({
      comment: { _id: "x", nick: "reader", comment: "hello" },
      config: { JEV_API_KEY: "jv_test" },
      caps,
      logger: noopLogger,
    });

    expect(result).toBeUndefined();
  });

  describe("VPNDetection", () => {
    /** 模拟 VPNDetection 接口的响应，返回 fetch 桩以便检查请求 */
    const answer = (body: unknown, status = 200) => {
      const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
        async () => new Response(JSON.stringify(body), { status }),
      );
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    /** 以给定配置与评论运行 postCheckSpam，默认已配置 Key 且 IP 为公网地址 */
    const check = (config: Record<string, unknown>, comment: Record<string, unknown> = {}) =>
      postCheckSpam({
        comment: { _id: "x", nick: "reader", comment: "hello", ip: "81.2.69.142", ...comment },
        config: { VPNDETECTION_KEY: "vpnd_test", ...config },
        caps,
        logger: noopLogger,
      });

    it.each([
      [undefined, { is_vpn: true, is_tor: false }, true],
      [undefined, { is_vpn: false, is_tor: true }, true],
      [undefined, { is_vpn: false, is_tor: false }, false],
      [undefined, { is_tor: false }, false],
      ["tor", { is_vpn: true, is_tor: false }, false],
      [" Tor, VPN ", { is_vpn: true, is_tor: false }, true],
    ])("VPNDETECTION_TYPES=%j 时 %j → %j", async (types, body, expected) => {
      answer(body);
      expect(await check({ VPNDETECTION_TYPES: types })).toBe(expected);
    });

    it("只发送 IP 地址", async () => {
      const fetchMock = answer({ is_vpn: false, is_tor: false });
      await check({}, { ip: "::ffff:81.2.69.142" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.vpndetection.io/81.2.69.142");
      expect(init.headers).toMatchObject({ Authorization: "Bearer vpnd_test" });
      expect(init.body).toBeUndefined();
      expect(JSON.stringify(init)).not.toMatch(/hello|reader/);
    });

    it.each([
      ["内网地址", {}, { ip: "192.168.1.1" }, false],
      ["本网络 0.0.0.0", {}, { ip: "0.0.0.0" }, false],
      ["CGNAT 100.64.0.1", {}, { ip: "100.64.0.1" }, false],
      ["TEST-NET-1 192.0.2.1", {}, { ip: "192.0.2.1" }, false],
      ["TEST-NET-3 203.0.113.7", {}, { ip: "203.0.113.7" }, false],
      ["基准测试 198.18.0.1", {}, { ip: "198.18.0.1" }, false],
      ["组播 224.0.0.1", {}, { ip: "224.0.0.1" }, false],
      ["IPv6 未指定 ::", {}, { ip: "::" }, false],
      ["IPv6 回环展开形式", {}, { ip: "0:0:0:0:0:0:0:1" }, false],
      ["IPv6 文档保留 2001:db8::1", {}, { ip: "2001:db8::1" }, false],
      ["IPv6 组播 ff02::1", {}, { ip: "ff02::1" }, false],
      ["IPv6 映射保留 IPv4", {}, { ip: "::ffff:203.0.113.7" }, false],
      ["IPv6 十六进制映射保留 IPv4", {}, { ip: "::ffff:c633:6401" }, false],
      ["没有 IP 地址", {}, { ip: undefined }, false],
      ["博主本人", { BLOGGER_EMAIL: "me@t.com" }, { mail: "me@t.com" }, false],
      ["预检测已判定为垃圾", {}, { isSpam: true }, true],
      ["未配置 Key", { VPNDETECTION_KEY: "" }, {}, undefined],
    ])("%s → 不查询", async (_name, config, comment, expected) => {
      const fetchMock = answer({ is_vpn: true });
      expect(await check(config, comment)).toBe(expected);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("请求失败 → undefined（失败放行）", async () => {
      answer({ error: "quota" }, 429);
      expect(await check({})).toBeUndefined();
    });

    /** 验证接口异常返回 200 + null/非对象时安全返回 false */
    it.each([null, "ok", 123])("200 返回非对象 %j → false", async (body) => {
      /** 模拟 200 非对象响应 */
      const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 200 })),
      );
      vi.stubGlobal("fetch", fetchMock);
      expect(await check({})).toBe(false);
    });

    /** 验证 Akismet key 无效时仍继续执行 VPNDetection 检查 */
    it("Akismet key 无效时仍执行 VPNDetection", async () => {
      /** 模拟 Akismet verifyKey 返回 false */
      setLibImporter((specifier) => {
        if (specifier === "akismet-api") {
          return Promise.resolve({
            /** 构造 Akismet 客户端桩 */
            AkismetClient: class {
              /** 模拟无效 key */
              verifyKey = () => Promise.resolve(false);
              /** 断言不会调用 checkSpam */
              checkSpam = () => Promise.resolve(false);
            },
          });
        }
        return Promise.reject(new Error(`unexpected ${specifier}`));
      });
      const fetchMock = answer({ is_vpn: true, is_tor: false });
      expect(await check({ AKISMET_KEY: "bad-key", SITE_URL: "https://t.test" })).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    /** 验证前置内容检测抛错时仍继续执行 VPNDetection 检查 */
    it("前置内容检测抛错时仍执行 VPNDetection", async () => {
      /** 模拟 Jev 请求抛错、VPNDetection 正常返回 */
      const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url) => {
        if (url.includes("vpndetection.io")) {
          return Promise.resolve(
            new Response(JSON.stringify({ is_vpn: false, is_tor: true }), { status: 200 }),
          );
        }
        return Promise.reject(new Error("jev down"));
      });
      vi.stubGlobal("fetch", fetchMock);
      expect(await check({ JEV_API_KEY: "jev-key" })).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.vpndetection.io/81.2.69.142",
        expect.anything(),
      );
    });
  });

  it("空配置 → undefined（无检测器）", async () => {
    const result = await postCheckSpam({
      comment: { _id: "x", mail: "z@t.com" },
      config: {},
      caps,
      logger: noopLogger,
    });
    expect(result).toBeUndefined();
  });
});
