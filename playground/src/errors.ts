export type FailureBody = { error?: string; servers?: string[] };

export function failureMessage(status: number, body: FailureBody): string {
  const servers = (body.servers ?? []).join("、");
  switch (status) {
    case 401:
      return "未登录或 admin-token 无效，请重新填写 token";
    case 404:
      return "会话不存在，请新建会话";
    case 409:
      return "当前会话正在回复中，请等待或停止";
    case 428:
      return `需要先完成授权：${servers}（playground 暂不支持在页面授权）`;
    case 502:
      return `MCP 不可用：${servers}`;
    default:
      return body.error ?? `请求失败（${status}）`;
  }
}
