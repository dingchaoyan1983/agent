import { describe, it, expect } from "vitest";
import { failureMessage } from "./errors.ts";

describe("failureMessage", () => {
  it("explains unauthorized requests", () => {
    expect(failureMessage(401, { error: "unauthorized" })).toBe("未登录或 admin-token 无效，请重新填写 token");
  });

  it("explains a busy session", () => {
    expect(failureMessage(409, { error: "session is busy" })).toBe("当前会话正在回复中，请等待或停止");
  });

  it("lists the MCP servers that need authorization", () => {
    expect(failureMessage(428, { servers: ["jira", "wiki"] })).toContain("jira、wiki");
  });

  it("lists the MCP servers that are unavailable", () => {
    expect(failureMessage(502, { servers: ["jira"] })).toContain("jira");
  });

  it("falls back to the server message or the status code", () => {
    expect(failureMessage(500, {})).toBe("请求失败（500）");
    expect(failureMessage(404, { error: "not found" })).toBe("会话不存在，请新建会话");
  });
});
