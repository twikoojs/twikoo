/**
 * 评论 HTML 消毒统一入口（导入入库与邮件出口共用，口径与 COMMENT_SUBMIT 一致）。
 */
import type { Capabilities } from "../ports/capabilities";
import { getDomPurify } from "./lib-loader";

/**
 * 消毒评论 HTML：剥离脚本、事件处理器与 style，保留正常排版标签。
 * @param content 原始 HTML
 * @param caps 平台能力声明
 * @returns 消毒后 HTML
 */
export async function sanitizeCommentHtml(content: string, caps: Capabilities): Promise<string> {
  const DOMPurify = await getDomPurify(caps);
  return DOMPurify.sanitize(content, { FORBID_TAGS: ["style"], FORBID_ATTR: ["style"] });
}