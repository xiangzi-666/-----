/**
 * OpenAI messages → 单条 CLI 提示词。
 *
 * 豆包 CLI 的 `-p` 只接受一段提示词，不区分 system/assistant 角色；这里用显式
 * 标签保留语义，避免把系统约束丢掉。图片/视频/文件输入 CLI 未声明支持，
 * 一律拒绝，不静默丢弃（否则视觉评审会拿到“没图也能评”的假结论）。
 */
function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export const MAX_PROMPT_CHARS = 262144;

export function messagesToPrompt(messages = []) {
  const parts = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = String(message?.role ?? 'user');
    const content = message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'text') parts.push(String(block.text ?? ''));
        else if (block?.type === 'image_url') throw coded('CLI_UNSUPPORTED_INPUT', '豆包 CLI 未声明图片输入能力，拒绝以文本模型方式发送图片');
        else if (block?.type === 'video_url') throw coded('CLI_UNSUPPORTED_INPUT', '豆包 CLI 未声明视频输入能力，拒绝以文本模型方式发送视频');
        else throw coded('CLI_UNSUPPORTED_INPUT', `豆包 CLI 不支持的内容块：${block?.type ?? 'unknown'}`);
      }
      continue;
    }
    if (content === null || content === undefined) continue;
    const label = role === 'system' ? '系统要求' : role === 'assistant' ? '上一轮回答' : role === 'tool' ? '工具结果' : '用户';
    parts.push(`${label}：\n${String(content)}`);
  }
  const prompt = parts.join('\n\n').trim();
  if (!prompt) throw coded('CLI_PROMPT_REQUIRED', '执行请求没有可发送的提示词');
  if ([...prompt].length > MAX_PROMPT_CHARS) throw coded('CLI_PROMPT_TOO_LONG', `提示词超过 CLI 上限（${MAX_PROMPT_CHARS} 字符）`);
  return prompt;
}
